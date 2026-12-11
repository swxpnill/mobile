import * as Crypto from 'expo-crypto';
import {
  type ErrorCode,
  type HttpMethod,
  type TransportResponse,
  apiErrorBodySchema,
} from '@tonnage/shared';
import type { ZodType } from 'zod';
import { useSession } from '../auth/session';
import { timed } from './netStatus';
import { getTransport } from './transport';

/** A non-2xx response from the API, with the contract's `{ code, message, details? }`. */
/**
 * Tonnage is locked (TON-62 PR 2): no request leaves the phone with the person's session until they
 * unlock. A locked phone's sync uses its own sync-only token (`src/offline/syncAuth.ts`).
 */
export class LockedError extends Error {
  constructor() {
    super('Tonnage is locked');
    this.name = 'LockedError';
  }
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: ErrorCode,
    message: string,
    readonly details?: unknown,
    /** From `Retry-After` (a login lock, a rate limit, BUSY): whole seconds to wait, when the server said. */
    readonly retryAfterSeconds?: number,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

/**
 * `Retry-After` as whole seconds from now: a delay ("900") or an HTTP date (RFC 9110 §10.2.3),
 * never below 0. Undefined when absent or malformed.
 */
export function parseRetryAfter(value: string | undefined, now = Date.now()): number | undefined {
  const v = value?.trim();
  if (!v) return undefined;
  if (/^\d+$/.test(v)) return Number(v);
  // A date has letters (a weekday, a month); "-5" or "1.5" is neither form.
  if (!/[a-z]/i.test(v)) return undefined;
  const at = Date.parse(v);
  return Number.isNaN(at) ? undefined : Math.max(0, Math.floor((at - now) / 1000));
}

export { REQUEST_TIMEOUT_MS } from './netStatus';

export interface ApiInit<T> {
  method?: HttpMethod;
  body?: unknown;
  /** Adds an `Idempotency-Key`, created once and reused if this call retries. */
  idempotent?: boolean;
  /**
   * A key the caller holds across retries of one submit (see `useSubmitKey`), so a retry after a
   * lost answer replays the first result instead of creating a second record.
   */
  idempotencyKey?: string;
  /** Parses the 2xx body; a mismatch is a bug, not a user error. */
  schema?: ZodType<T>;
  /** Send the access token (default). Public routes such as `/v1/meta` pass `false`. */
  auth?: boolean;
  /**
   * Send this bearer instead of the session's (sign-up: the person's token before the session holds
   * it). Never refreshed: a 401 is the caller's to handle.
   */
  token?: string;
  /** Send `X-Device-Time` (this phone's clock at send time) so the server can measure its offset. */
  deviceTime?: boolean;
}

/** A 2xx body with the response's `Date` header (null when the server sent none). */
export interface ApiResult<T> {
  body: T;
  date: string | null;
}

const successListeners = new Set<() => void>();

/**
 * Calls `listener` after every 2xx answer: the server is reachable again, so work kept on this
 * phone while offline can go (Ruling 5). Listeners must not throw. Returns the unsubscribe.
 */
export function onApiSuccess(listener: () => void): () => void {
  successListeners.add(listener);
  return () => void successListeners.delete(listener);
}

/**
 * One API call through the current transport. Adds the access token; on a 401 runs the shared
 * single-flight refresh and retries once. A failed refresh signs the user out; a network failure
 * never does (the phone may simply be offline).
 */
export async function api<T = unknown>(path: string, init: ApiInit<T> = {}): Promise<T> {
  return (await apiWithDate(path, init)).body;
}

/** `api()`, also returning the response's `Date` header (for the device clock offset, §6.6). */
export async function apiWithDate<T = unknown>(
  path: string,
  init: ApiInit<T> = {},
): Promise<ApiResult<T>> {
  const {
    method = 'GET',
    body,
    idempotent,
    idempotencyKey,
    schema,
    auth = true,
    deviceTime,
    token,
  } = init;
  const key = idempotencyKey ?? (idempotent ? Crypto.randomUUID() : undefined);

  let sentWith: string | undefined;
  const send = async (): Promise<TransportResponse> => {
    const headers: Record<string, string> = {};
    sentWith = token ?? useSession.getState().accessToken;
    if ((auth || token) && sentWith) headers.authorization = `Bearer ${sentWith}`;
    if (key) headers['idempotency-key'] = key;
    if (deviceTime) headers['x-device-time'] = new Date().toISOString();
    return timed((await getTransport()).request({ method, path, headers, body }));
  };

  if (auth && !token && useSession.getState().status === 'locked') throw new LockedError();
  const identity = useSession.getState().identity;
  let res = await send();
  // Signed out or switched person while this was out: never resend it as someone else.
  const samePerson = useSession.getState().identity === identity;
  // A wrong password on a signed-in route (change password) is a 401 too, but the token is fine:
  // refreshing and resending would only count a second failure toward the lock.
  const badPassword = (res.body as { code?: unknown } | null)?.code === 'INVALID_CREDENTIALS';
  if (res.status === 401 && !badPassword && auth && !token && samePerson && useSession.getState().refreshToken) {
    const current = useSession.getState().accessToken;
    if (current && current !== sentWith) {
      // Another request already refreshed while this one was out: just retry with the new token.
      // Rotating again would waste a rotation and invite the chained-rotation edge (F1.4 review).
      res = await send();
    } else {
      const refreshed = await useSession.getState().refresh(); // shared by concurrent callers
      if (refreshed) res = await send();
    }
  }
  if (res.status < 200 || res.status >= 300) throw toApiError(res);
  for (const listener of successListeners) listener();
  return {
    body: (schema ? schema.parse(res.body) : res.body) as T,
    date: res.headers.date ?? null,
  };
}

function toApiError(res: TransportResponse): ApiError {
  const parsed = apiErrorBodySchema.safeParse(res.body);
  if (parsed.success) {
    return new ApiError(
      res.status,
      parsed.data.code,
      parsed.data.message,
      parsed.data.details,
      parseRetryAfter(res.headers['retry-after']),
    );
  }
  return new ApiError(res.status, 'INTERNAL', 'Something went wrong');
}

/**
 * True when the installed app is older than the server's minimum. Compares numerically
 * (1.10.0 > 1.2.0). Anything malformed returns false: a bad version string must never lock users
 * out of the app.
 */
export function needsForceUpdate(appVersion: string, minSupported: string): boolean {
  const parse = (v: string) => {
    const parts = v.trim().split('.');
    if (parts.length === 0 || parts.some((p) => !/^\d+$/.test(p))) return null;
    return parts.map(Number);
  };
  const a = parse(appVersion);
  const m = parse(minSupported);
  if (!a || !m) return false;
  for (let i = 0; i < Math.max(a.length, m.length); i++) {
    const x = a[i] ?? 0;
    const y = m[i] ?? 0;
    if (x !== y) return x < y;
  }
  return false;
}

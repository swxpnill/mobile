import AsyncStorage from '@react-native-async-storage/async-storage';
import { NetworkError, meSchema, type ErrorCode } from '@tonnage/shared';
import * as Crypto from 'expo-crypto';
import { ApiError, type ApiInit, type ApiResult, LockedError, apiWithDate } from '../api/client';
import { ME_CACHE_KEY } from '../api/hooks/me';
import { timed } from '../api/netStatus';
import { getTransport } from '../api/transport';
import { useSession } from '../auth/session';

/** Roles whose phone syncs while Tonnage is locked: supervisors (owners sync once unlocked). */
const LOCKED_SYNC_ROLES = new Set(['supervisor']);
/**
 * How long a sync token is reused, on this phone's own clock from when it arrived: a minute short of
 * its 15 minutes, so a slow phone clock or a long request never sends an expired one.
 */
const REUSE_FOR_MS = 14 * 60_000;

let cached: { token: string; expiresAt: number; identity: number } | null = null;

/** Forgets the sync-only token (unlock, sign-out, a change of person). */
export function clearSyncToken(): void {
  cached = null;
}

useSession.subscribe((s, prev) => {
  if (s.identity !== prev.identity || (prev.status === 'locked' && s.status !== 'locked')) clearSyncToken();
});

async function lockedRoleMaySync(): Promise<boolean> {
  try {
    const me = meSchema.safeParse(JSON.parse((await AsyncStorage.getItem(ME_CACHE_KEY)) ?? 'null'));
    return me.success && LOCKED_SYNC_ROLES.has(me.data.role);
  } catch {
    return false;
  }
}

async function syncToken(): Promise<string> {
  const { identity } = useSession.getState();
  if (cached && cached.identity === identity && Date.now() < cached.expiresAt) return cached.token;
  const got = await useSession.getState().rotateForSync();
  if (!got) throw new LockedError();
  cached = { token: got.accessToken, expiresAt: Date.now() + REUSE_FOR_MS, identity };
  return got.accessToken;
}

/**
 * The sync engine's requests (push, tasks, done today). Unlocked: the normal API call. Locked
 * (TON-62 PR 2): a supervisor's phone uses a sync-only token that the server accepts on the sync
 * routes alone; it never enters the session store, so no screen can use it. Other roles wait for
 * the unlock (`LockedError`).
 */
export async function syncApi<T = unknown>(path: string, init: ApiInit<T> = {}): Promise<ApiResult<T>> {
  if (useSession.getState().status !== 'locked') return apiWithDate(path, init);
  if (!(await lockedRoleMaySync())) throw new LockedError();

  const { method = 'GET', body, idempotent, idempotencyKey, schema, deviceTime } = init;
  const key = idempotencyKey ?? (idempotent ? Crypto.randomUUID() : undefined);
  const send = async (token: string) => {
    const headers: Record<string, string> = { authorization: `Bearer ${token}` };
    if (key) headers['idempotency-key'] = key;
    if (deviceTime) headers['x-device-time'] = new Date().toISOString();
    return timed((await getTransport()).request({ method, path, headers, body }));
  };

  let res = await send(await syncToken());
  const code = () => (res.body as { code?: ErrorCode } | null)?.code;
  if (res.status === 401 && code() === 'SCOPE') {
    // A route the sync token may not use: a programming error, never retried.
    throw new ApiError(401, 'SCOPE', `${method} ${path} is not a sync route`);
  }
  if (res.status === 401) {
    clearSyncToken(); // expired or revoked: one fresh sync token, one retry
    res = await send(await syncToken());
  }
  if (res.status < 200 || res.status >= 300) {
    if (res.status >= 500) throw new NetworkError(`Sync failed (${res.status})`);
    const b = (res.body ?? {}) as { code?: ErrorCode; message?: string; details?: unknown };
    throw new ApiError(res.status, b.code ?? 'INTERNAL', b.message ?? `Request failed (${res.status})`, b.details);
  }
  return {
    body: (schema ? schema.parse(res.body) : res.body) as T,
    date: res.headers.date ?? null,
  };
}

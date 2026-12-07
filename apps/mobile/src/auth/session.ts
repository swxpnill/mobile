import * as Crypto from 'expo-crypto';
import * as SecureStore from 'expo-secure-store';
import {
  NetworkError,
  type TenantAccess,
  type TokenPair,
  type VerifyResponse,
  tenantAccessSchema,
  tokenPairSchema,
} from '@tonnage/shared';
import { create } from 'zustand';
import { timed } from '../api/netStatus';
import { getTransport } from '../api/transport';
import { setLastTenant } from '../prefs/device';
import { SESSION_PRESENT_KEY, forgetUnlock } from './unlock/storage';

export const REFRESH_KEY = 'tonnage.refresh';
export const DEVICE_KEY = 'tonnage.device';
/** The business the session is in (refreshed into at the next cold start) and the person's id. */
export const TENANT_KEY = 'tonnage.tenant';
export const PERSON_KEY = 'tonnage.person';

/** A cold start never waits longer than this for the server before opening the app. */
export const STARTUP_REFRESH_WAIT_MS = 8_000;

/**
 * `person`: signed in, no business chosen (TON-62: New here, invitations, Choose business). Tenant
 * routes refuse a person token; the app shows only the account screens. `signedIn`: in a business.
 */
export type SessionStatus = 'loading' | 'signedOut' | 'person' | 'signedIn' | 'locked';

interface SessionState {
  status: SessionStatus;
  /** Short-lived (15 min); memory only. */
  accessToken?: string;
  /** 60-day rotating token; also in SecureStore so a cold start can resume. */
  refreshToken?: string;
  /** Stable per install; refresh tokens are bound to it. */
  deviceId: string;
  /**
   * Changes whenever the person using the app changes (every sign-in and sign-out). Client data
   * fetched under an older identity must be dropped, never shown or cached.
   */
  identity: number;
  /** True when this session was resumed from storage at launch (not a sign-in on this run). */
  resumed: boolean;
  /** The business the access token is for; undefined for a person token. */
  tenantId?: string;
  /** The signed-in person, once known (verify, or a later `GET /v1/session`). */
  personId?: string;

  /**
   * Cold start (TON-62 PR 2): a stored session always starts `locked`. Reads only the non-secret
   * markers: no network call and no read of the refresh token before `unlock()`.
   */
  init(): Promise<void>;
  ensureDeviceId(): Promise<string>;
  /**
   * A new sign-in. A verify answer (or any pair with `tenantId: null`) leaves the person choosing a
   * business (`person`); a pair for a business (demo switch) goes straight in (`signedIn`).
   */
  signIn(pair: TokenPair | VerifyResponse): Promise<void>;
  /**
   * A new sign-in straight into one of the person's businesses: enters it with the verify answer's
   * person token first, then signs in once (no moment signed in without a business).
   */
  signInTo(verified: VerifyResponse, tenantId: string): Promise<void>;
  /** Enters a business the person has joined (`POST /v1/session/tenant`); bumps `identity`. */
  chooseTenant(tenantId: string): Promise<void>;
  /** Enters with an access token already issued (after creating a business or joining one). */
  enterTenant(access: TenantAccess): Promise<void>;
  /** Back to the person's account screens (Switch business, or a business that was lost). */
  leaveToChooser(): Promise<void>;
  /** Remembers who is signed in once the app learns it (e.g. from `GET /v1/session`). */
  setPerson(personId: string): void;
  signOut(): Promise<void>;
  /**
   * Rotates the token pair, into the business held (if any). Concurrent callers share one request.
   * Resolves `true` on success and `false` when the server refuses (the user is then signed out),
   * the business is no longer theirs (back to the chooser) or the session changed meanwhile;
   * rejects with `NetworkError` when offline or on a server error, leaving the session as it is.
   */
  refresh(): Promise<boolean>;
  /**
   * A sync-only access token for a locked phone's sync (TON-62 PR 2; the server accepts it on the
   * sync routes alone). Rotates the stored refresh token like `refresh()`, one rotation at a time
   * with it, and never puts the access token in this store. Null when the server refuses it (a
   * refused token signs out, as in `refresh()`) or there is no business.
   */
  rotateForSync(): Promise<{ accessToken: string; accessExpiresAt: string } | null>;
  lock(): void;
  /**
   * After the person proved who they are (phone lock or Tonnage PIN): reads the refresh token, then
   * resumes like a cold start used to (refresh with an 8 s cap; offline or slow opens the stored
   * session; a refused token signs out; a lost business goes to the chooser).
   */
  unlock(): Promise<void>;
}

let inflight: Promise<boolean> | null = null;
let syncInflight: Promise<{ accessToken: string; accessExpiresAt: string } | null> | null = null;
/**
 * Every rotation of the refresh token (a full refresh, a locked phone's sync refresh) runs after
 * the one before it, and each reads the newest stored token first. Two rotations of one token in
 * parallel would look like a stolen token to the server and sign the phone out.
 */
let rotation: Promise<unknown> = Promise.resolve();
function serially<T>(fn: () => Promise<T>): Promise<T> {
  const run = rotation.then(fn, fn);
  rotation = run.catch(() => undefined);
  return run;
}
/** The newest refresh token: SecureStore is written before any use, so it is the source of truth. */
async function currentRefreshToken(fallback: string | undefined): Promise<string | undefined> {
  return (await SecureStore.getItemAsync(REFRESH_KEY)) ?? fallback;
}
/**
 * Bumped by signIn and signOut (a change of person). A refresh that started in an older epoch must
 * not write its result back — otherwise a sign-out racing a refresh could revive the session.
 * Switching business does not bump it: the refresh token is the person's, and a rotation the
 * server made must never be thrown away (the old token would then look stolen).
 */
let epoch = 0;
/** `identity` values: bumped on every change of person and of business (cached data is dropped). */
let identitySeq = 0;
const nextIdentity = () => (identitySeq += 1);
/** A refresh token the server issued after the session it belonged to was signed out. */
let orphan: string | undefined;

const initial = {
  status: 'loading' as SessionStatus,
  accessToken: undefined,
  refreshToken: undefined,
  deviceId: '',
  identity: 0,
  resumed: false,
};

/** Best-effort server revoke of a refresh token; never throws. */
export async function revoke(refreshToken: string): Promise<void> {
  try {
    const t = await getTransport();
    await timed(
      t.request({ method: 'POST', path: '/v1/auth/sign-out', headers: {}, body: { refreshToken } }),
    );
  } catch {
    // Offline or server error: the token still expires on its own; sign-out on this phone goes on.
  }
}

type SignOutListener = (s: { accessToken: string | undefined; deviceId: string }) => void;
const signOutListeners = new Set<SignOutListener>();

/** Runs `fn` at the start of every sign-out, with the credentials being dropped. Returns unsubscribe. */
export function onSignOut(fn: SignOutListener): () => void {
  signOutListeners.add(fn);
  return () => signOutListeners.delete(fn);
}

type SignInListener = (session: VerifyResponse['session']) => Promise<void> | void;
const signInListeners = new Set<SignInListener>();

/**
 * Runs `fn` on every sign-in that carries the person's session (a verify answer), before the
 * session status changes; awaited. The lock (TON-62 PR 2) remembers the person and rule this way,
 * without this module importing it. Returns unsubscribe.
 */
export function onSignedIn(fn: SignInListener): () => void {
  signInListeners.add(fn);
  return () => signInListeners.delete(fn);
}

type TenantChangeListener = (s: { accessToken: string | undefined; deviceId: string; tenantId: string }) => void;
const tenantChangeListeners = new Set<TenantChangeListener>();

/**
 * Runs `fn` just before the session leaves a business (switching, or back to the chooser), with
 * that business's access token, e.g. to stop its pushes to this phone. Returns unsubscribe.
 */
export function onTenantChange(fn: TenantChangeListener): () => void {
  tenantChangeListeners.add(fn);
  return () => tenantChangeListeners.delete(fn);
}

/** `POST /v1/session/tenant` with a person (or business) token. */
async function requestTenant(token: string | undefined, tenantId: string) {
  const t = await getTransport();
  return timed(
    t.request({
      method: 'POST',
      path: '/v1/session/tenant',
      headers: token ? { authorization: `Bearer ${token}` } : {},
      body: { tenantId },
    }),
  );
}

function leavingTenant(s: { accessToken?: string; deviceId: string; tenantId?: string }): void {
  if (!s.tenantId) return;
  for (const fn of tenantChangeListeners) {
    try {
      fn({ accessToken: s.accessToken, deviceId: s.deviceId, tenantId: s.tenantId });
    } catch {
      // a listener's failure must not keep the session in the old business
    }
  }
}

const signedOutState = () => ({
  status: 'signedOut' as SessionStatus,
  accessToken: undefined,
  refreshToken: undefined,
  tenantId: undefined,
  personId: undefined,
  identity: nextIdentity(),
  resumed: false,
});

async function forgetStored(): Promise<void> {
  await SecureStore.deleteItemAsync(SESSION_PRESENT_KEY);
  await forgetUnlock();
  await SecureStore.deleteItemAsync(REFRESH_KEY);
  await SecureStore.deleteItemAsync(TENANT_KEY);
  await SecureStore.deleteItemAsync(PERSON_KEY);
}

export const useSession = create<SessionState>((set, get) => ({
  ...initial,

  async ensureDeviceId() {
    if (get().deviceId) return get().deviceId;
    let id = await SecureStore.getItemAsync(DEVICE_KEY);
    if (!id) {
      id = Crypto.randomUUID();
      await SecureStore.setItemAsync(DEVICE_KEY, id);
    }
    set({ deviceId: id });
    return id;
  },

  async init() {
    await get().ensureDeviceId();
    let present = (await SecureStore.getItemAsync(SESSION_PRESENT_KEY)) === '1';
    if (!present) {
      // An install from before PR 2 has a token but no marker: mark it once, then never again.
      present = (await SecureStore.getItemAsync(REFRESH_KEY)) !== null;
      if (present) await SecureStore.setItemAsync(SESSION_PRESENT_KEY, '1');
    }
    if (!present) {
      set({ status: 'signedOut' });
      return;
    }
    const tenantId = (await SecureStore.getItemAsync(TENANT_KEY)) ?? undefined;
    const personId = (await SecureStore.getItemAsync(PERSON_KEY)) ?? undefined;
    // Killing and reopening the app is never a way past the lock.
    set({ tenantId, personId, resumed: true, status: 'locked' });
  },

  async unlock() {
    if (get().status !== 'locked') return;
    if (get().accessToken) {
      // Locked by auto-lock while in use: the session in memory is still good.
      set({ status: get().tenantId ? 'signedIn' : 'person', resumed: true });
      return;
    }
    const refreshToken = (await SecureStore.getItemAsync(REFRESH_KEY)) ?? undefined;
    if (!refreshToken) {
      set(signedOutState());
      await forgetStored();
      return;
    }
    set({ refreshToken });
    const attempt = get()
      .refresh()
      .then((ok) => (ok ? 'ok' : 'refused'))
      .catch((e: unknown) => {
        if (e instanceof NetworkError) return 'offline' as const;
        throw e;
      });
    let cap: ReturnType<typeof setTimeout> | undefined;
    const slow = new Promise<'slow'>((resolve) => {
      cap = setTimeout(() => resolve('slow'), STARTUP_REFRESH_WAIT_MS);
    });
    const outcome = await Promise.race([attempt, slow]);
    clearTimeout(cap);
    if (outcome === 'refused' && get().status !== 'person') return; // signed out by refresh()
    // Offline or slow → open with the stored session; the next request refreshes once the network
    // is back (a slow refresh keeps going meanwhile). In a business → the app; else account screens.
    set({ resumed: true, status: get().tenantId ? 'signedIn' : 'person' });
  },

  async signIn(pair) {
    epoch += 1;
    await SecureStore.setItemAsync(SESSION_PRESENT_KEY, '1');
    if ('session' in pair) {
      for (const fn of signInListeners) {
        try {
          await fn(pair.session);
        } catch {
          // a listener's failure must not stop the sign-in
        }
      }
    }
    const personId = 'session' in pair ? pair.session.person.id : undefined;
    const tenantId = pair.tenantId ?? undefined;
    await SecureStore.setItemAsync(REFRESH_KEY, pair.refreshToken);
    if (tenantId) await SecureStore.setItemAsync(TENANT_KEY, tenantId);
    else await SecureStore.deleteItemAsync(TENANT_KEY);
    if (personId) await SecureStore.setItemAsync(PERSON_KEY, personId);
    else await SecureStore.deleteItemAsync(PERSON_KEY);
    set({
      status: tenantId ? 'signedIn' : 'person',
      accessToken: pair.accessToken,
      refreshToken: pair.refreshToken,
      tenantId,
      personId,
      identity: nextIdentity(),
      resumed: false,
    });
    if (personId && tenantId) await setLastTenant(personId, tenantId);
  },

  async signInTo(verified, tenantId) {
    const res = await requestTenant(verified.accessToken, tenantId);
    if (res.status !== 200) throw new ChooseTenantError(res.status, res.body);
    const access = tenantAccessSchema.parse(res.body);
    await get().signIn({
      ...verified,
      accessToken: access.accessToken,
      accessExpiresAt: access.accessExpiresAt,
      tenantId: access.tenantId,
    });
  },

  async chooseTenant(tenantId) {
    const send = () => requestTenant(get().accessToken, tenantId);
    let res = await send();
    // A person token runs out like any other: rotate (staying where we are) and try once more.
    if (res.status === 401 && (await get().refresh())) res = await send();
    if (res.status !== 200) throw new ChooseTenantError(res.status, res.body);
    await get().enterTenant(tenantAccessSchema.parse(res.body));
  },

  async enterTenant(access) {
    const before = get();
    if (before.tenantId && before.tenantId !== access.tenantId) leavingTenant(before);
    await SecureStore.setItemAsync(TENANT_KEY, access.tenantId);
    set({
      status: 'signedIn',
      accessToken: access.accessToken,
      tenantId: access.tenantId,
      identity: nextIdentity(),
      resumed: false,
    });
    const personId = get().personId;
    if (personId) await setLastTenant(personId, access.tenantId);
  },

  async leaveToChooser() {
    const before = get();
    leavingTenant(before);
    await SecureStore.deleteItemAsync(TENANT_KEY);
    // The access token (a tenant token works on the person routes too) stays until it runs out.
    set({ status: 'person', tenantId: undefined, identity: nextIdentity(), resumed: false });
  },

  setPerson(personId) {
    if (get().personId === personId) return;
    set({ personId });
    void SecureStore.setItemAsync(PERSON_KEY, personId);
  },

  async signOut() {
    epoch += 1;
    const { refreshToken, accessToken, deviceId } = get();
    // Goodbyes (e.g. "stop pushing to this phone") get the old credentials and never delay sign-out.
    for (const fn of signOutListeners) {
      try {
        fn({ accessToken, deviceId });
      } catch {
        // a listener's failure must not keep the person signed in
      }
    }
    const pending = inflight ?? syncInflight;
    // Signed out on this phone at once, whatever the network does next.
    set(signedOutState());
    await forgetStored();
    if (refreshToken) await revoke(refreshToken);
    // A refresh that was in flight may have been rotated by the server: revoke its successor too.
    if (pending) await pending.catch(() => false);
    if (orphan) {
      const o = orphan;
      orphan = undefined;
      await revoke(o);
    }
  },

  refresh() {
    inflight ??= serially(async () => {
      const started = epoch;
      const { deviceId, tenantId } = get();
      const refreshToken = await currentRefreshToken(get().refreshToken);
      if (!refreshToken || started !== epoch) return false;
      const t = await getTransport();
      const res = await timed(
        t.request({
          method: 'POST',
          path: '/v1/auth/refresh',
          headers: {},
          body: { refreshToken, deviceId, ...(tenantId ? { tenantId } : {}) },
        }),
      );
      if (started !== epoch) {
        // Signed out (or in as someone else) meanwhile: never write this result back.
        if (res.status === 200) orphan = tokenPairSchema.parse(res.body).refreshToken;
        return false;
      }
      if (res.status === 200) {
        const pair = tokenPairSchema.parse(res.body);
        // Persist before use: if the app dies now, the next launch has the live token.
        await SecureStore.setItemAsync(REFRESH_KEY, pair.refreshToken);
        if (started !== epoch) {
          orphan = pair.refreshToken;
          await forgetStored();
          return false;
        }
        set({ refreshToken: pair.refreshToken });
        const now = get();
        if (now.tenantId && pair.tenantId === null) {
          // The business held is no longer theirs (left, removed, suspended): back to the chooser,
          // with the person token. Nothing is resent as them in a business.
          set({ accessToken: pair.accessToken });
          await get().leaveToChooser();
          return false;
        }
        // The business may have changed while this was out (a switch): keep the newer access token.
        if ((pair.tenantId ?? undefined) === now.tenantId) set({ accessToken: pair.accessToken });
        return true;
      }
      if (res.status === 401) {
        // The server refused the token (expired, revoked, reused): sign out on this phone. Not via
        // signOut(), which waits for the in-flight refresh — this one.
        epoch += 1;
        set(signedOutState());
        await forgetStored();
        return false;
      }
      // 5xx and the like: a server hiccup must not sign everyone out.
      throw new NetworkError(`Refresh failed (${res.status})`);
    }).finally(() => {
      inflight = null;
    });
    return inflight;
  },

  rotateForSync() {
    syncInflight ??= serially(async () => {
      const started = epoch;
      const { deviceId, tenantId } = get();
      const refreshToken = await currentRefreshToken(get().refreshToken);
      if (!refreshToken || !tenantId || started !== epoch) return null;
      const t = await getTransport();
      const res = await timed(
        t.request({
          method: 'POST',
          path: '/v1/auth/refresh',
          headers: {},
          body: { refreshToken, deviceId, tenantId, scope: 'sync' },
        }),
      );
      if (started !== epoch) {
        if (res.status === 200) orphan = tokenPairSchema.parse(res.body).refreshToken;
        return null;
      }
      if (res.status === 200) {
        const pair = tokenPairSchema.parse(res.body);
        await SecureStore.setItemAsync(REFRESH_KEY, pair.refreshToken);
        if (started !== epoch) {
          orphan = pair.refreshToken;
          await forgetStored();
          return null;
        }
        // Unlocked meanwhile: the store's copy follows the rotation (its access token stays full).
        if (get().refreshToken !== undefined) set({ refreshToken: pair.refreshToken });
        if (pair.scope !== 'sync') return null; // never treat a full token as the sync one, or the reverse
        return { accessToken: pair.accessToken, accessExpiresAt: pair.accessExpiresAt };
      }
      if (res.status === 401) {
        epoch += 1;
        set(signedOutState());
        await forgetStored();
        return null;
      }
      if (res.status === 403) return null; // no capture role in this business: nothing to sync
      throw new NetworkError(`Sync refresh failed (${res.status})`);
    }).finally(() => {
      syncInflight = null;
    });
    return syncInflight;
  },

  lock() {
    const { status } = get();
    if (status === 'signedIn' || status === 'person') set({ status: 'locked' });
  },
}));

/** `POST /v1/session/tenant` refused (404: not one of theirs any more). */
export class ChooseTenantError extends Error {
  constructor(
    readonly status: number,
    readonly body: unknown,
  ) {
    super(`Could not enter the business (${status})`);
    this.name = 'ChooseTenantError';
  }
}

/** Tests and "app killed" simulations: forget everything held in memory. */
export function resetSessionForTests(): void {
  inflight = null;
  syncInflight = null;
  rotation = Promise.resolve();
  orphan = undefined;
  epoch += 1;
  useSession.setState({ ...initial, tenantId: undefined, personId: undefined, identity: nextIdentity() });
}

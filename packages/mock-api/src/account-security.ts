import { type PasswordProblem, passwordProblems } from '@tonnage/shared';
import { fromIso } from './clock.ts';
import { validationError, type IssueDetail } from './errors.ts';
import { dropDevice } from './notifications.ts';
import { sessionOf } from './people.ts';
import { issueTokens, pruneTokens, revokeDevice, touchDevice } from './sessions.ts';
import type { MockState, PersonRec } from './store.ts';

const PROBLEM_MESSAGES: Record<PasswordProblem, string> = {
  length: 'Use 8 to 128 characters',
  common: 'That password is too common',
  personal: 'Leave your name and email out of the password',
  same: 'Choose a password you have not used before',
};

/** 422 `VALIDATION` for a password refused by the shared rules, at `field`; nothing when it passes. */
export function assertPasswordAllowed(
  field: 'password' | 'newPassword' | 'new',
  problems: PasswordProblem[],
): void {
  if (problems.length === 0) return;
  const details: IssueDetail[] = problems.map((p) => ({ path: [field], message: PROBLEM_MESSAGES[p] }));
  throw validationError(details);
}

export { passwordProblems };

/** A phone signs in as the person: person token pair plus the session (the shape of `VerifyResponse`). */
export function signInPhone(
  state: MockState,
  person: PersonRec,
  deviceId: string,
  deviceName: string | null,
  now: number,
) {
  pruneTokens(state, now);
  touchDevice(state, person.id, deviceId, deviceName, now, true);
  const pair = issueTokens(state, person.id, deviceId, null, now);
  return { ...pair, session: sessionOf(state, person, now) };
}

/**
 * Signs out every phone of the person except `keepDeviceId`: refresh tokens revoked, access tokens
 * dropped, pushes unregistered. Returns how many phones had a live session.
 */
export function signOutOtherPhones(state: MockState, personId: string, keepDeviceId: string, now: number): number {
  const live = new Set<string>();
  for (const rec of Object.values(state.refreshTokens)) {
    if (rec.personId === personId && rec.deviceId !== keepDeviceId && rec.revokedAt === null && now < fromIso(rec.expiresAt)) {
      live.add(rec.deviceId);
    }
  }
  for (const [token, rec] of Object.entries(state.accessTokens)) {
    if (rec.personId === personId && rec.deviceId !== keepDeviceId) delete state.accessTokens[token];
  }
  for (const deviceId of live) {
    revokeDevice(state, personId, deviceId, now);
    for (const u of state.users) if (u.personId === personId) dropDevice(state, u.id, deviceId);
  }
  return live.size;
}

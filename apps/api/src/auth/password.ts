import { hash, verify, type Algorithm } from '@node-rs/argon2';
import type { PasswordHasher } from '@tonnage/shared';

export type { PasswordHasher };

/** OWASP minimum for Argon2id: 19 MiB, 2 passes, 1 lane. Units: `memoryCost` is KiB. */
/** `Algorithm` is an ambient const enum (unusable under isolatedModules); Argon2id is 2 in its type definitions. */
const ARGON2ID = 2 as Algorithm;
const PARAMS = { algorithm: ARGON2ID, memoryCost: 19_456, timeCost: 2, parallelism: 1 } as const;

export function createPasswordHasher(): PasswordHasher {
  return {
    hash: (password) => hash(password, PARAMS),
    async verify(stored, password) {
      try {
        return await verify(stored, password);
      } catch {
        // A malformed stored hash is "no match", never a 500.
        return false;
      }
    },
  };
}

const PHC = /^\$argon2id\$v=\d+\$m=(\d+),t=(\d+),p=(\d+)\$/;

/** True when the stored hash is not Argon2id at the current cost (m, t, p), so a login should re-hash it. */
export function needsRehash(stored: string): boolean {
  const m = PHC.exec(stored);
  if (!m) return true;
  return Number(m[1]) !== PARAMS.memoryCost || Number(m[2]) !== PARAMS.timeCost || Number(m[3]) !== PARAMS.parallelism;
}

/**
 * A real Argon2id hash of a password nobody has, computed once at startup. A login for an unknown
 * email verifies against it so the answer takes as long as for a known one.
 */
export const dummyHash: string = await hash('\u0000tonnage-no-such-account', PARAMS);

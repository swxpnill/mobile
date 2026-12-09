import { scrypt, scryptAsync } from '@noble/hashes/scrypt.js';
import { bytesToHex, hexToBytes, randomBytes } from '@noble/hashes/utils.js';

/**
 * Password hashing for the mock. The real API uses Argon2id (native); this runs inside the app
 * (Hermes), so it uses scrypt from `@noble/hashes` at a low cost behind the same interface. Only
 * the API's hasher is security-relevant.
 */
export interface PasswordHasher {
  hash(password: string): Promise<string>;
  verify(hash: string, password: string): Promise<boolean>;
}

const PARAMS = { N: 2 ** 12, r: 8, p: 1, dkLen: 32 } as const;
const SALT_BYTES = 16;
const enc = new TextEncoder();

/** Equal-time comparison of two byte arrays (no early exit; `node:crypto` is not in Hermes). */
export function timingSafeEqual(a: Uint8Array, b: Uint8Array): boolean {
  let diff = a.length ^ b.length;
  const n = Math.max(a.length, b.length);
  for (let i = 0; i < n; i += 1) diff |= (a[i] ?? 0) ^ (b[i] ?? 0);
  return diff === 0;
}

/** Equal-time comparison of two strings (UTF-8 bytes). */
export function timingSafeEqualStrings(a: string, b: string): boolean {
  return timingSafeEqual(enc.encode(a), enc.encode(b));
}

const format = (salt: Uint8Array, key: Uint8Array) => `scrypt$${bytesToHex(salt)}$${bytesToHex(key)}`;

function parse(hash: string): { salt: Uint8Array; key: Uint8Array } | null {
  const [kind, salt, key, ...rest] = hash.split('$');
  if (kind !== 'scrypt' || !salt || !key || rest.length > 0) return null;
  try {
    return { salt: hexToBytes(salt), key: hexToBytes(key) };
  } catch {
    return null;
  }
}

export const passwordHasher: PasswordHasher = {
  async hash(password) {
    const salt = randomBytes(SALT_BYTES);
    return format(salt, await scryptAsync(enc.encode(password), salt, PARAMS));
  },
  async verify(hash, password) {
    const parsed = parse(hash);
    if (!parsed) return false;
    const key = await scryptAsync(enc.encode(password), parsed.salt, PARAMS);
    return timingSafeEqual(key, parsed.key);
  },
};

const memo = new Map<string, string>();
/**
 * A hash of `password` computed synchronously and once per process: the seed gives every sample
 * person the dev password on every reset, and hashing eight people each time would be slow.
 */
export function hashOnce(password: string): string {
  let h = memo.get(password);
  if (h === undefined) {
    const salt = randomBytes(SALT_BYTES);
    h = format(salt, scrypt(enc.encode(password), salt, PARAMS));
    memo.set(password, h);
  }
  return h;
}

/** A hash nobody's password matches, for the unknown-email login path to verify against (equal work). */
export const dummyHash = (): string => hashOnce('\u0000tonnage-no-such-account');

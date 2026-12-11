import { PIN_MAX_TRIES } from '@tonnage/shared';
import { pbkdf2Async } from '@noble/hashes/pbkdf2.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js';
import * as Crypto from 'expo-crypto';
import * as SecureStore from 'expo-secure-store';
import { useSession } from '../session';
import { PIN_FAILS_KEY, PIN_KEY, secureOpts } from './storage';

/**
 * PBKDF2-SHA256 work per check. Not yet calibrated on a low-end phone (the plan's ~300 ms target):
 * set conservatively for Hermes; stored with each hash, so a later raise re-hashes on the next
 * success. A 4-digit PIN's real protection is the Keystore-encrypted storage, the 5-try wipe and
 * server-side sign-out of the phone, not this cost (signup-fresh-start.md §2.1).
 */
export const PIN_ITERATIONS = 10_000;

interface PinRecord {
  v: 1;
  alg: 'pbkdf2-sha256';
  iter: number;
  /** hex */
  salt: string;
  /** hex */
  hash: string;
}

function derive(pin: string, salt: Uint8Array, iter: number): Promise<Uint8Array> {
  return pbkdf2Async(sha256, pin, salt, { c: iter, dkLen: 32 });
}

/** Compares in time that does not depend on where the bytes differ. */
function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a[i]! ^ b[i]!;
  return diff === 0;
}

async function readRecord(): Promise<PinRecord | null> {
  try {
    const r = JSON.parse((await SecureStore.getItemAsync(PIN_KEY)) ?? 'null') as PinRecord | null;
    return r && r.v === 1 && r.alg === 'pbkdf2-sha256' ? r : null;
  } catch {
    return null;
  }
}

/** Stores a hash of `pin` (never the PIN) and clears the wrong-PIN count. */
export async function savePin(pin: string, iterations: number = PIN_ITERATIONS): Promise<void> {
  const salt = Crypto.getRandomValues(new Uint8Array(16));
  const hash = await derive(pin, salt, iterations);
  const rec: PinRecord = {
    v: 1,
    alg: 'pbkdf2-sha256',
    iter: iterations,
    salt: bytesToHex(salt),
    hash: bytesToHex(hash),
  };
  await SecureStore.setItemAsync(PIN_KEY, JSON.stringify(rec), secureOpts);
  await SecureStore.deleteItemAsync(PIN_FAILS_KEY);
}

export async function hasPin(): Promise<boolean> {
  return (await readRecord()) !== null;
}

export async function deletePin(): Promise<void> {
  await SecureStore.deleteItemAsync(PIN_KEY);
  await SecureStore.deleteItemAsync(PIN_FAILS_KEY);
}

export type PinCheck = 'ok' | { wrong: number } | 'wiped';

/**
 * Checks a PIN. A wrong one counts (the count survives restarts); the fifth in a row signs this
 * phone out and deletes the PIN, so only signing in again gets back in.
 */
export async function checkPin(pin: string): Promise<PinCheck> {
  const rec = await readRecord();
  if (!rec) return 'wiped';
  const got = await derive(pin, hexToBytes(rec.salt), rec.iter);
  if (sameBytes(got, hexToBytes(rec.hash))) {
    await SecureStore.deleteItemAsync(PIN_FAILS_KEY);
    return 'ok';
  }
  const fails = Number((await SecureStore.getItemAsync(PIN_FAILS_KEY)) ?? '0') + 1;
  if (fails >= PIN_MAX_TRIES) {
    await deletePin();
    await useSession.getState().signOut();
    return 'wiped';
  }
  await SecureStore.setItemAsync(PIN_FAILS_KEY, String(fails), secureOpts);
  return { wrong: PIN_MAX_TRIES - fails };
}

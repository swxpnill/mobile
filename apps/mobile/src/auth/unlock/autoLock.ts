import { AUTO_LOCK_CHOICES_MS, type AutoLockMs, DEFAULT_AUTO_LOCK_MS } from '@tonnage/shared';
import * as ScreenCapture from 'expo-screen-capture';
import * as SecureStore from 'expo-secure-store';
import { useEffect } from 'react';
import { AppState } from 'react-native';
import { useSession } from '../session';
import { AUTO_LOCK_KEY, BACKGROUNDED_KEY, secureOpts } from './storage';

/** Due when the app has been in the background at least `autoLockMs` (0: any return locks). */
export function shouldAutoLock(i: { backgroundedAt: number | null; now: number; autoLockMs: number }): boolean {
  return i.backgroundedAt !== null && i.now - i.backgroundedAt >= i.autoLockMs;
}

/** This phone's choice: Immediately, 1, 5 (default) or 15 minutes. */
export async function getAutoLockMs(): Promise<AutoLockMs> {
  const v = Number(await SecureStore.getItemAsync(AUTO_LOCK_KEY));
  return (AUTO_LOCK_CHOICES_MS as readonly number[]).includes(v) && (await SecureStore.getItemAsync(AUTO_LOCK_KEY)) !== null
    ? (v as AutoLockMs)
    : DEFAULT_AUTO_LOCK_MS;
}

export async function setAutoLockMs(ms: AutoLockMs): Promise<void> {
  await SecureStore.setItemAsync(AUTO_LOCK_KEY, String(ms), secureOpts);
}

/**
 * Locks Tonnage when it comes back after the chosen time in the background (TON-62 PR 2). Only
 * `background` counts: `inactive` (the OS unlock prompt, a system dialog) never does, so a prompt
 * cannot re-lock in a loop. The time is also written down, for the record; a killed app always
 * starts locked anyway.
 */
export function useAutoLock(): void {
  useEffect(() => {
    let backgroundedAt: number | null = null;
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'background') {
        backgroundedAt = Date.now();
        void SecureStore.setItemAsync(BACKGROUNDED_KEY, String(backgroundedAt), secureOpts);
        return;
      }
      if (state !== 'active') return;
      const since = backgroundedAt;
      backgroundedAt = null;
      if (since === null) return;
      const now = Date.now();
      void getAutoLockMs().then((autoLockMs) => {
        if (shouldAutoLock({ backgroundedAt: since, now, autoLockMs })) useSession.getState().lock();
      });
    });
    return () => sub.remove();
  }, []);
}

/** FLAG_SECURE while locked: the recent-apps thumbnail is blank and the lock cannot be captured. */
export function useScreenCaptureWhileLocked(): void {
  const locked = useSession((s) => s.status === 'locked');
  useEffect(() => {
    if (locked) void ScreenCapture.preventScreenCaptureAsync('lock').catch(() => undefined);
    else void ScreenCapture.allowScreenCaptureAsync('lock').catch(() => undefined);
  }, [locked]);
}

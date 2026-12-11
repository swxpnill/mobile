import { type UnlockMethod, unlockMethod } from '@tonnage/shared';
import { create } from 'zustand';
import { unlockCopy } from '../../copy/unlock';
import { useSession } from '../session';
import { authenticateWithPhone, phoneSecurity } from './phoneLock';
import { hasPinRecord, readNeed } from './storage';
import { deletePin } from './tonnagePin';

export type UnlockPhase = 'idle' | 'prompting' | 'pin' | 'set_pin' | 'set_phone_lock' | 'lockout' | 'error';

interface UnlockState {
  method: UnlockMethod | null;
  phase: UnlockPhase;
  /** A line for the Sign in screen after the app signed this phone out (e.g. the lock was removed). */
  notice: string | null;
  /** Decides how this phone unlocks now (the phone's lock may have changed) and starts it. */
  evaluate(): Promise<void>;
  /** Asks Android: face, fingerprint or the phone's PIN. */
  unlockWithPhone(): Promise<void>;
  /**
   * After a fresh sign-in (the password or email code was the proof): a plant role on a phone without a screen lock
   * sets a Tonnage PIN (`set_pin`); a money role sets a phone lock (`set_phone_lock`). No prompt.
   */
  checkSetup(): Promise<void>;
}

const initial = { method: null, phase: 'idle' as UnlockPhase, notice: null };
let evaluating: Promise<void> | null = null;

export const useUnlock = create<UnlockState>((set, get) => ({
  ...initial,

  evaluate() {
    evaluating ??= (async () => {
      const [security, need, hasTonnagePin] = await Promise.all([phoneSecurity(), readNeed(), hasPinRecord()]);
      const method = unlockMethod({ security, need, hasTonnagePin });
      set({ method });
      switch (method.kind) {
        case 'phone':
          await get().unlockWithPhone();
          return;
        case 'tonnage_pin':
          set({ phase: 'pin' });
          return;
        case 'set_phone_lock':
          set({ phase: 'set_phone_lock' });
          return;
        case 'set_tonnage_pin':
          // The phone's lock was removed and there is no Tonnage PIN: nothing on this phone proves who
          // this is, so only signing in again can (then a PIN is set). Rule 4 of the design.
          set({ phase: 'idle', notice: unlockCopy.lockRemoved });
          await useSession.getState().signOut();
          return;
      }
    })().finally(() => {
      evaluating = null;
    });
    return evaluating;
  },

  async checkSetup() {
    const [security, need, hasTonnagePin] = await Promise.all([phoneSecurity(), readNeed(), hasPinRecord()]);
    const method = unlockMethod({ security, need, hasTonnagePin });
    set({
      method,
      notice: null, // signed in again: the reason for the last sign-out is no longer news
      phase: method.kind === 'set_tonnage_pin' ? 'set_pin' : method.kind === 'set_phone_lock' ? 'set_phone_lock' : 'idle',
    });
  },

  async unlockWithPhone() {
    if (get().phase === 'prompting') return;
    set({ phase: 'prompting' });
    const r = await authenticateWithPhone(unlockCopy.prompt);
    if (r === 'ok') {
      // The phone's own lock now protects Tonnage: a leftover Tonnage PIN is only a liability.
      if (await hasPinRecord()) await deletePin();
      await useSession.getState().unlock();
      set({ phase: 'idle' });
      return;
    }
    if (r === 'cancelled') set({ phase: 'idle' });
    else if (r === 'lockout') set({ phase: 'lockout' });
    else if (r === 'unavailable' && (await phoneSecurity()) === 'none') {
      // The lock went away between the check and the prompt: decide again.
      set({ phase: 'idle' });
      await get().evaluate();
    } else set({ phase: 'error' });
  },
}));

export function resetUnlockForTests(): void {
  evaluating = null;
  useUnlock.setState({ ...initial });
}

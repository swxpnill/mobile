import { type UnlockMethod, unlockMethod } from '@tonnage/shared';
import { create } from 'zustand';
import { unlockCopy } from '../../copy/unlock';
import { useSession } from '../session';
import { authenticateWithPhone, phoneSecurity } from './phoneLock';
import { hasPinRecord, readNeed } from './storage';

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
  /** Called after any successful unlock (phone or Tonnage PIN). */
  onUnlocked: Array<() => Promise<void> | void>;
}

const initial = { method: null, phase: 'idle' as UnlockPhase, notice: null };
let evaluating: Promise<void> | null = null;

export const useUnlock = create<UnlockState>((set, get) => ({
  ...initial,
  onUnlocked: [],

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
          // this is, so only an OTP can (then a PIN is set). Rule 4 of the design.
          set({ phase: 'idle', notice: unlockCopy.lockRemoved });
          await useSession.getState().signOut();
          return;
      }
    })().finally(() => {
      evaluating = null;
    });
    return evaluating;
  },

  async unlockWithPhone() {
    if (get().phase === 'prompting') return;
    set({ phase: 'prompting' });
    const r = await authenticateWithPhone(unlockCopy.prompt);
    if (r === 'ok') {
      for (const fn of get().onUnlocked) await fn();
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

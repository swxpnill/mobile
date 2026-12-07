import { useEffect, useState } from 'react';
import { AppState } from 'react-native';
import { useSession } from '../../auth/session';
import { readPerson } from '../../auth/unlock/storage';
import { useUnlock } from '../../auth/unlock/store';
import { SetPhoneLockScreen } from './SetPhoneLockScreen';
import { SetPinScreen } from './SetPinScreen';

/**
 * TON-62 PR 2, over the signed-in app: after a fresh sign-in (or when the person's rule tightens), a
 * phone without a screen lock gets a Tonnage PIN (plant roles) or must set a phone lock (owner,
 * city staff) before anything else. Checked again when the app returns from the phone's settings.
 */
export function SetupGate() {
  const phase = useUnlock((s) => s.phase);
  const status = useSession((s) => s.status);
  const [mobile, setMobile] = useState<string | null>(null);

  useEffect(
    () =>
      useSession.subscribe((s, prev) => {
        const inNow = s.status === 'signedIn' || s.status === 'person';
        const freshSignIn = prev.status === 'signedOut' || prev.status === 'loading';
        if (inNow && freshSignIn) void useUnlock.getState().checkSetup();
      }),
    [],
  );

  useEffect(() => {
    const sub = AppState.addEventListener('change', (s) => {
      const p = useUnlock.getState().phase;
      if (s === 'active' && (p === 'set_pin' || p === 'set_phone_lock')) void useUnlock.getState().checkSetup();
    });
    return () => sub.remove();
  }, []);

  useEffect(() => {
    if (phase === 'set_pin') void readPerson().then((p) => setMobile(p?.mobile ?? ''));
  }, [phase]);

  if (status !== 'signedIn' && status !== 'person') return null;
  if (phase === 'set_phone_lock') return <SetPhoneLockScreen />;
  if (phase === 'set_pin' && mobile !== null) {
    return <SetPinScreen mobile={mobile} onDone={() => void useUnlock.getState().checkSetup()} />;
  }
  return null;
}

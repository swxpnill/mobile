import { describe, expect, it } from 'vitest';
import { lockNeed, unlockMethod, type LockNeed, type PhoneSecurity } from './policy.ts';

describe('lockNeed', () => {
  it('owner or city staff anywhere needs a phone lock', () => {
    expect(lockNeed(['supervisor', 'city_staff'])).toBe('phone_lock_required');
    expect(lockNeed(['owner'])).toBe('phone_lock_required');
    expect(lockNeed(['plant_head', 'supervisor'])).toBe('phone_or_pin');
    expect(lockNeed([])).toBe('phone_or_pin');
  });
});

describe('unlockMethod', () => {
  it.each<[PhoneSecurity, LockNeed, boolean, string]>([
    ['secret', 'phone_lock_required', false, 'phone'],
    ['biometric', 'phone_or_pin', true, 'phone'], // the phone's lock wins over a Tonnage PIN
    ['none', 'phone_or_pin', true, 'tonnage_pin'],
    ['none', 'phone_or_pin', false, 'set_tonnage_pin'],
    ['none', 'phone_lock_required', true, 'set_phone_lock'], // a PIN never satisfies a money role
  ])('%s / %s / pin=%s → %s', (security, need, hasTonnagePin, kind) => {
    expect(unlockMethod({ security, need, hasTonnagePin }).kind).toBe(kind);
  });
});

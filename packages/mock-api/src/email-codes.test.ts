import { describe, expect, it } from 'vitest';
import { checkCode, issueCode, issueDecoyCode, verifyCodeDevice } from './email-codes.ts';
import { emptyState } from './store.ts';

const NOW = Date.UTC(2026, 11, 1, 4, 30);
const EMAIL = 'x@acme.example';

const refusal = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    return { status: (e as { status: number }).status, code: (e as { code: string }).code };
  }
  return null;
};

describe('decoy codes (mock)', () => {
  it("a decoy's own code is refused and counts as a wrong try, up to the lock", () => {
    const state = emptyState();
    issueDecoyCode(state, EMAIL, 'reset', NOW, null, '424242'); // a stubbed random source
    for (let i = 1; i <= 4; i += 1) {
      expect(refusal(() => checkCode(state, EMAIL, 'reset', '424242', NOW))).toEqual({ status: 401, code: 'CODE_INVALID' });
    }
    expect(refusal(() => checkCode(state, EMAIL, 'reset', '424242', NOW))).toEqual({ status: 429, code: 'CODE_LOCKED' });
    expect(state.emailCodes[0]?.attempts).toBe(5);
  });

  it('a verify decoy never opens, even after the email registers; a real code replaces only real codes', () => {
    const state = emptyState();
    issueDecoyCode(state, EMAIL, 'verify', NOW, 'phone-b', '123456');
    expect(refusal(() => checkCode(state, EMAIL, 'verify', '123456', NOW, 'phone-b'))).toEqual({ status: 401, code: 'CODE_INVALID' });
    // the email is now registered on phone A: its real code, and phone B's decoy is still a decoy
    issueCode(state, EMAIL, 'verify', NOW, 'phone-a');
    expect(verifyCodeDevice(state, EMAIL)).toBe('phone-a');
    expect(refusal(() => checkCode(state, EMAIL, 'verify', '123456', NOW, 'phone-b'))).toEqual({ status: 401, code: 'CODE_INVALID' });
    expect(checkCode(state, EMAIL, 'verify', '123456', NOW, 'phone-a').deviceId).toBe('phone-a');
    issueCode(state, EMAIL, 'verify', NOW, 'phone-c'); // a new registration elsewhere: A's real code dies, B's decoy stays
    expect(state.emailCodes.map((c) => [c.deviceId, c.decoy])).toEqual([
      ['phone-b', true],
      ['phone-c', false],
    ]);
  });
});

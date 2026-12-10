import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createEmailCodeService } from '../src/auth/email-code.service.ts';
import { Refusal } from '../src/auth/refusal.ts';
import { buildTestApp, closeTestApps, testEnv, TEST_NOW, type TestApp } from './helpers.ts';

afterEach(closeTestApps);

const EMAIL = 'x@acme.example';

/** What a refusal (or a pass) looks like to the caller. */
const outcome = (r: { id: string } | Refusal) => (r instanceof Refusal ? `${r.status} ${r.code}` : 'ok');

describe('email code service: decoys (spec 5.2)', () => {
  let t: TestApp;
  beforeEach(async () => {
    t = await buildTestApp();
    await t.reset();
  });

  // The random source is stubbed: the decoy's code is known to the test, as it never is to anyone else.
  const codes = () => createEmailCodeService({ env: testEnv(), randomCode: () => '424242' });

  it("a decoy's own code is refused and counts as a wrong try, up to the lock", async () => {
    const svc = codes();
    await t.db.transaction((tx) => svc.issueDecoy(tx, EMAIL, 'reset', null, 'phone-a', TEST_NOW));
    const answers: string[] = [];
    for (let i = 0; i < 5; i += 1) {
      answers.push(outcome(await t.db.transaction((tx) => svc.check(tx, EMAIL, 'reset', '424242', null, TEST_NOW))));
    }
    expect(answers).toEqual(['401 CODE_INVALID', '401 CODE_INVALID', '401 CODE_INVALID', '401 CODE_INVALID', '429 CODE_LOCKED']);
    const rows = await t.ownerDb.$client.query(`select attempts, decoy from email_codes`);
    expect(rows.rows).toEqual([{ attempts: 5, decoy: true }]);
  });

  it("a verify decoy never opens, even once the email has a real code on another phone; a real code replaces only real codes", async () => {
    const svc = codes();
    await t.db.transaction((tx) => svc.issueDecoy(tx, EMAIL, 'verify', 'phone-b', 'phone-b', TEST_NOW));
    // DEV_EMAIL_CODE (123456) is the real code in test; the decoy's own code is 424242
    await t.db.transaction((tx) => svc.issue(tx, EMAIL, 'verify', 'phone-a', 'phone-a', TEST_NOW));
    expect(await t.db.transaction((tx) => svc.liveVerifyDevice(tx, EMAIL))).toBe('phone-a');
    expect(outcome(await t.db.transaction((tx) => svc.check(tx, EMAIL, 'verify', '424242', 'phone-b', TEST_NOW)))).toBe('401 CODE_INVALID');
    expect(outcome(await t.db.transaction((tx) => svc.check(tx, EMAIL, 'verify', '123456', 'phone-b', TEST_NOW)))).toBe('401 CODE_INVALID');
    expect(outcome(await t.db.transaction((tx) => svc.check(tx, EMAIL, 'verify', '123456', 'phone-a', TEST_NOW)))).toBe('ok');
    // a new registration elsewhere: phone A's real code goes, phone B's decoy stays (and is still a decoy)
    await t.db.transaction((tx) => svc.issue(tx, EMAIL, 'verify', 'phone-c', 'phone-c', TEST_NOW));
    const rows = await t.ownerDb.$client.query(`select device_id, decoy from email_codes order by device_id`);
    expect(rows.rows).toEqual([
      { device_id: 'phone-b', decoy: true },
      { device_id: 'phone-c', decoy: false },
    ]);
  });
});

import { describe, expect, it } from 'vitest';
import {
  PASSWORD_PROBLEM_MESSAGES,
  SAMPLE_WORLD,
  changePasswordResponseSchema,
  invalidCredentialsDetailsSchema,
  passwordProblemsIn,
  personSchema,
  registerResponseSchema,
  resetResponseSchema,
  sessionSchema,
  tenantAccessSchema,
  tokenPairSchema,
  userSchema,
  validationDetailsSchema,
  verifyResponseSchema,
} from '@tonnage/shared';
import {
  DEV_EMAIL_CODE,
  DEV_PASSWORD,
  DEVICE_A,
  DEVICE_B,
  MINUTE,
  PEOPLE,
  SECOND,
  type ContractTarget,
  type TargetFactory,
  call,
  expectError,
  expectOk,
  expectSameResponse,
  newKey,
  parseExact,
  personSignIn,
  personSignInByPhone,
  registerAndVerify,
  tokenFor,
  useTarget,
} from '../harness.ts';

const PASSWORD = 'Quartz-Meadow-482';
const NEW_PASSWORD = 'Granite-Orchard-731';
const LOCK_SECONDS = 900;

let mobileSeq = 0;
/** A valid Indian mobile no other case or fixture uses. */
const nextMobile = () => `98000${String((mobileSeq += 1)).padStart(5, '0')}`;

interface Who {
  name: string;
  email: string;
  mobile: string;
  password: string;
}
const who = (email: string, over: Partial<Who> = {}): Who => ({
  name: 'Asha Verma',
  email,
  mobile: nextMobile(),
  password: PASSWORD,
  ...over,
});

const post = (t: ContractTarget, path: string, body: unknown, token?: string) =>
  call(t, 'POST', path, { body, ...(token ? { token } : {}) });
const registerReq = (t: ContractTarget, w: Who, deviceId = DEVICE_A) =>
  post(t, '/v1/auth/register', { ...w, deviceId });
const verifyEmail = (t: ContractTarget, email: string, code = DEV_EMAIL_CODE, deviceId: string = DEVICE_A) =>
  post(t, '/v1/auth/verify-email', { email, code, deviceId });
const resend = (t: ContractTarget, email: string, deviceId = DEVICE_A) =>
  post(t, '/v1/auth/verify-email/resend', { email, deviceId });
const login = (t: ContractTarget, email: string, password: string, deviceId = DEVICE_A) =>
  post(t, '/v1/auth/login', { email, password, deviceId });
const forgot = (t: ContractTarget, email: string, deviceId = DEVICE_A) =>
  post(t, '/v1/auth/password/forgot', { email, deviceId });
const reset = (t: ContractTarget, email: string, newPassword: string, code = DEV_EMAIL_CODE, deviceId = DEVICE_A) =>
  post(t, '/v1/auth/password/reset', { email, code, newPassword, deviceId });
const refresh = (t: ContractTarget, refreshToken: string, deviceId: string) =>
  post(t, '/v1/auth/refresh', { refreshToken, deviceId });
const invite = (t: ContractTarget, owner: string, body: object) =>
  call(t, 'POST', '/v1/users', { token: owner, idempotencyKey: newKey(), body });

/** 202: the body, if there is one, is the register answer. */
function expectAccepted(res: { status: number; body: unknown }): void {
  expect(res.status, JSON.stringify(res.body)).toBe(202);
  if (res.body !== null && res.body !== undefined) parseExact(registerResponseSchema, res.body);
}

/** What a client sees of a failed login: status, body and the one header that matters. */
const seen = (res: { status: number; body: unknown; headers: Record<string, string> }) => ({
  status: res.status,
  body: res.body,
  retryAfter: res.headers['retry-after'] ?? null,
});

const triesLeft = (res: { body: unknown }) =>
  invalidCredentialsDetailsSchema.parse((res.body as { details?: unknown }).details).triesLeft;

/** `n` failed logins; returns the answers. */
async function failLogins(t: ContractTarget, email: string, n: number, password = 'Wrong-Horse-Battery-1') {
  const out = [];
  for (let i = 0; i < n; i += 1) out.push(await login(t, email, password));
  return out;
}

const validationPaths = (res: { status: number; body: unknown }) => {
  const err = expectError(res as never, 422, 'VALIDATION');
  return validationDetailsSchema.parse(err.details).map((d) => d.path.join('.'));
};

export function register(factory: TargetFactory): void {
  describe('M8 email auth', () => {
    const target = useTarget(factory);

    describe('register and verify', () => {
      it('register answers 201 and the dev code verifies', async () => {
        const t = target();
        const w = who('asha.verma@x.example', { mobile: '9800000001' });
        const reg = expectOk(
          await registerReq(t, { ...w, email: ' Asha.Verma@X.Example ' }),
          registerResponseSchema,
          201,
        );
        expect(reg).toEqual({ resendAfterSeconds: 30 });
        const v = expectOk(await verifyEmail(t, w.email), verifyResponseSchema);
        expect(v.tenantId).toBeNull();
        expect(v.session.tenants).toEqual([]);
        expect(v.session.invitations).toEqual([]);
        expect(v.session.person).toMatchObject({ email: 'asha.verma@x.example', mobile: '+919800000001', name: 'Asha Verma' });
        // the session is real: the person token reads it, and the password now signs in
        expectOk(await login(t, w.email, w.password), verifyResponseSchema);
      });

      it('register an existing verified email answers the same 201 and sends no code', async () => {
        const t = target();
        const w = who('bina.rao@x.example');
        const first = await registerReq(t, w);
        await verifyEmail(t, w.email);
        t.clock.advance(MINUTE);
        const again = await registerReq(t, { ...w, name: 'Someone Else', mobile: nextMobile(), password: NEW_PASSWORD });
        expectOk(again, registerResponseSchema, 201);
        expectSameResponse(again, first);
        // no verify code was issued, so the dev code means nothing
        expectError(await verifyEmail(t, w.email), 401, 'CODE_INVALID');
        // and nothing about the account changed
        expectError(await login(t, w.email, NEW_PASSWORD), 401, 'INVALID_CREDENTIALS');
        const v = expectOk(await login(t, w.email, w.password), verifyResponseSchema);
        expect(v.session.person).toMatchObject({ name: 'Asha Verma', mobile: `+91${w.mobile}` });
      });

      it('register an existing unverified email replaces its name, mobile and password', async () => {
        const t = target();
        const first = who('chitra.nair@x.example', { name: 'Chitra First' });
        const second = who('chitra.nair@x.example', { name: 'Chitra Second', password: NEW_PASSWORD });
        expectOk(await registerReq(t, first), registerResponseSchema, 201);
        t.clock.advance(30 * SECOND);
        expectOk(await registerReq(t, second), registerResponseSchema, 201);
        const v = expectOk(await verifyEmail(t, first.email), verifyResponseSchema);
        expect(v.session.person).toMatchObject({ name: 'Chitra Second', mobile: `+91${second.mobile}` });
        expectError(await login(t, first.email, first.password), 401, 'INVALID_CREDENTIALS');
        expectOk(await login(t, first.email, second.password), verifyResponseSchema);
      });

      it('register twice within 30 s sends one code and answers 201 both times', async () => {
        const t = target();
        const w = who('dev.iyer@x.example');
        expectOk(await registerReq(t, w), registerResponseSchema, 201);
        t.clock.advance(10 * SECOND);
        expectOk(await registerReq(t, w), registerResponseSchema, 201);
        // The only observable of "one code" is that the code works once and the account is one account.
        expectOk(await verifyEmail(t, w.email), verifyResponseSchema);
        expectError(await verifyEmail(t, w.email), 401, 'CODE_INVALID');
      });

      it('register refuses weak passwords and bad emails with 422 VALIDATION', async () => {
        const t = target();
        for (const [password, label] of [
          ['short1', 'too short'],
          ['password', 'common'],
          ['x'.repeat(129), 'too long'],
          ['ashaverma-2026', 'contains the name'],
          ['zebra.mohan.99', 'contains the email local part'],
        ] as const) {
          const res = await registerReq(t, who('zebra.mohan@x.example', { password }));
          expect(validationPaths(res), label).toContain('password');
        }
        expect(validationPaths(await registerReq(t, who('not-an-email')))).toContain('email');
      });

      it('verify wrong code 401 CODE_INVALID; 5 wrong 429 CODE_LOCKED; then the right code is refused until a new one', async () => {
        const t = target();
        const w = who('esha.gupta@x.example');
        await registerReq(t, w);
        for (let i = 1; i <= 4; i += 1) expectError(await verifyEmail(t, w.email, '000000'), 401, 'CODE_INVALID');
        expectError(await verifyEmail(t, w.email, '000000'), 429, 'CODE_LOCKED');
        expectError(await verifyEmail(t, w.email), 429, 'CODE_LOCKED');
        // a new code (after the resend window) starts a fresh count
        t.clock.advance(30 * SECOND);
        expectAccepted(await resend(t, w.email));
        expectOk(await verifyEmail(t, w.email), verifyResponseSchema);
      });

      it('verify at exactly 10:00 is 401 CODE_EXPIRED', async () => {
        const t = target();
        const w = who('farid.khan@x.example');
        await registerReq(t, w);
        t.clock.advance(10 * MINUTE);
        expectError(await verifyEmail(t, w.email), 401, 'CODE_EXPIRED');
      });

      it('verify just inside 10:00 still works', async () => {
        const t = target();
        const w = who('gita.shah@x.example');
        await registerReq(t, w);
        t.clock.advance(10 * MINUTE - SECOND);
        expectOk(await verifyEmail(t, w.email), verifyResponseSchema);
      });

      it('verify for an email that never registered is 401 CODE_INVALID', async () => {
        expectError(await verifyEmail(target(), 'nobody.here@x.example'), 401, 'CODE_INVALID');
      });

      it('resend inside 30 s is 429 RESEND_TOO_SOON; after 30 s 202', async () => {
        const t = target();
        const w = who('hari.das@x.example');
        await registerReq(t, w);
        expectError(await resend(t, w.email), 429, 'RESEND_TOO_SOON');
        t.clock.advance(29 * SECOND);
        expectError(await resend(t, w.email), 429, 'RESEND_TOO_SOON');
        t.clock.advance(SECOND);
        expectAccepted(await resend(t, w.email));
      });

      it('resend answers a pending registration and an unknown email alike, window included', async () => {
        const t = target();
        const w = who('hari.das@x.example');
        const unknown = 'nobody.here@x.example';
        await registerReq(t, w);
        t.clock.advance(30 * SECOND); // the registration's own window is over; both start fresh
        const sequence = async (email: string) => {
          const out = [seen(await resend(t, email))];
          out.push(seen(await resend(t, email)));
          t.clock.advance(29 * SECOND);
          out.push(seen(await resend(t, email)));
          t.clock.advance(SECOND);
          out.push(seen(await resend(t, email)));
          return out;
        };
        const known = await sequence(w.email);
        const none = await sequence(unknown);
        expect(known.map((r) => r.status)).toEqual([202, 429, 429, 202]);
        expect(none).toEqual(known);
        // the unknown email's window is keyed by the email alone
        expectError(await resend(t, unknown), 429, 'RESEND_TOO_SOON');
      });
    });

    describe('login', () => {
      it('login works for the sample owner and returns one tenant', async () => {
        const t = target();
        const v = expectOk(await login(t, PEOPLE.rahul.email, DEV_PASSWORD), verifyResponseSchema);
        expect(v.tenantId).toBeNull();
        expect(v.session.person).toMatchObject({ email: PEOPLE.rahul.email });
        expect(v.session.tenants.map((m) => m.tenantId)).toEqual([SAMPLE_WORLD.tenant.id]);
        expect(v.session.tenants[0]).toMatchObject({ userId: PEOPLE.rahul.id, role: 'owner' });
        expect(v.session.invitations).toEqual([]);
      });

      it('login normalises the email', async () => {
        const t = target();
        const v = expectOk(await login(t, ' Rahul.Mehta@ACME.example ', DEV_PASSWORD), verifyResponseSchema);
        expect(v.session.person.email).toBe('rahul.mehta@acme.example');
      });

      it('password is not trimmed', async () => {
        const t = target();
        const w = who('ila.menon@x.example', { password: ' spaced pass 9 ' });
        await registerAndVerify(t, w);
        expectError(await login(t, w.email, 'spaced pass 9'), 401, 'INVALID_CREDENTIALS');
        expectOk(await login(t, w.email, ' spaced pass 9 '), verifyResponseSchema);
      });

      it('wrong password 401 INVALID_CREDENTIALS with triesLeft 9, 8, …', async () => {
        const t = target();
        const answers = await failLogins(t, PEOPLE.rahul.email, 9);
        answers.forEach((res, i) => {
          expectError(res, 401, 'INVALID_CREDENTIALS');
          expect(triesLeft(res)).toBe(9 - i);
        });
      });

      it('unknown email answers exactly like a wrong password', async () => {
        const t = target();
        const known = await failLogins(t, PEOPLE.rahul.email, 10);
        const unknown = await failLogins(t, 'no.such.person@x.example', 10);
        known.forEach((res, i) => {
          expect(seen(unknown[i]!), `attempt ${i + 1}`).toEqual(seen(res));
        });
        // 9 × 401 with the same countdown, then the lock, for both
        expect(known.slice(0, 9).map((r) => [r.status, triesLeft(r)])).toEqual(
          [9, 8, 7, 6, 5, 4, 3, 2, 1].map((n) => [401, n]),
        );
        expectError(known[9]!, 423, 'LOGIN_LOCKED');
        expectError(unknown[9]!, 423, 'LOGIN_LOCKED');
        expect(unknown[9]!.headers['retry-after']).toBe(String(LOCK_SECONDS));
      });

      it('10th failure 423 LOGIN_LOCKED with retry-after 900; right password refused while locked; works at 15:00', async () => {
        const t = target();
        const answers = await failLogins(t, PEOPLE.rahul.email, 10);
        for (const res of answers.slice(0, 9)) expectError(res, 401, 'INVALID_CREDENTIALS');
        expectError(answers[9]!, 423, 'LOGIN_LOCKED');
        expect(answers[9]!.headers['retry-after']).toBe(String(LOCK_SECONDS));

        const refused = await login(t, PEOPLE.rahul.email, DEV_PASSWORD);
        expectError(refused, 423, 'LOGIN_LOCKED');
        expect(Number(refused.headers['retry-after'])).toBeGreaterThan(0);
        expect(Number(refused.headers['retry-after'])).toBeLessThanOrEqual(LOCK_SECONDS);

        // a refused try does not extend the lock
        t.clock.advance(15 * MINUTE - SECOND);
        expectError(await login(t, PEOPLE.rahul.email, DEV_PASSWORD), 423, 'LOGIN_LOCKED');
        t.clock.advance(SECOND);
        expectOk(await login(t, PEOPLE.rahul.email, DEV_PASSWORD), verifyResponseSchema);
      });

      it('unverified login with the right password is 403 EMAIL_UNVERIFIED and sends a code; wrong password is 401', async () => {
        const t = target();
        const w = who('jaya.pillai@x.example');
        await registerReq(t, w);
        t.clock.advance(10 * MINUTE); // the registration code is dead
        expectError(await login(t, w.email, w.password), 403, 'EMAIL_UNVERIFIED');
        // ... and the 403 sent a fresh one
        expectOk(await verifyEmail(t, w.email), verifyResponseSchema);

        const v = who('kabir.joshi@x.example');
        await registerReq(t, v);
        t.clock.advance(10 * MINUTE);
        const wrong = await login(t, v.email, 'Wrong-Horse-Battery-1');
        expectError(wrong, 401, 'INVALID_CREDENTIALS');
        expect(triesLeft(wrong)).toBe(9);
        // a wrong password reveals and sends nothing
        expectError(await verifyEmail(t, v.email), 401, 'CODE_EXPIRED');
      });
    });

    describe('forgot, reset and change password', () => {
      it('forgot answers 202 for known and unknown emails', async () => {
        const t = target();
        const known = await forgot(t, PEOPLE.rahul.email);
        const unknown = await forgot(t, 'no.such.person@x.example');
        expectAccepted(known);
        expectSameResponse(unknown, known);
        // a code goes only to the account: the unknown email has none to use
        expectError(await reset(t, 'no.such.person@x.example', NEW_PASSWORD), 401, 'CODE_INVALID');
        // and nobody can reset without asking first
        expectError(await reset(t, PEOPLE.pooja.email, NEW_PASSWORD), 401, 'CODE_INVALID');
      });

      it('reset with the code signs in this phone, signs out the other phone (its refresh 401) and clears the lock', async () => {
        const t = target();
        const other = await personSignIn(t, PEOPLE.rahul.email, DEVICE_B);
        await failLogins(t, PEOPLE.rahul.email, 10);
        expectError(await login(t, PEOPLE.rahul.email, DEV_PASSWORD), 423, 'LOGIN_LOCKED');

        expectAccepted(await forgot(t, PEOPLE.rahul.email, DEVICE_A));
        const done = expectOk(await reset(t, PEOPLE.rahul.email, NEW_PASSWORD), resetResponseSchema);
        expect(done.signedOutPhones).toBe(1);
        expect(done.tenantId).toBeNull();
        expect(done.session.person.email).toBe(PEOPLE.rahul.email);
        expect(done.session.tenants.map((m) => m.tenantId)).toEqual([SAMPLE_WORLD.tenant.id]);

        expectError(await refresh(t, other.refreshToken, DEVICE_B), 401, 'UNAUTHENTICATED');
        expectOk(await refresh(t, done.refreshToken, DEVICE_A), tokenPairSchema);

        // the lock is gone, the count starts over, and only the new password signs in
        expectOk(await login(t, PEOPLE.rahul.email, NEW_PASSWORD), verifyResponseSchema);
        const old = await login(t, PEOPLE.rahul.email, DEV_PASSWORD);
        expectError(old, 401, 'INVALID_CREDENTIALS');
        expect(triesLeft(old)).toBe(9);
      });

      it('reset refuses the old password as new (422 VALIDATION details.newPassword)', async () => {
        const t = target();
        expectAccepted(await forgot(t, PEOPLE.rahul.email));
        const refused = await reset(t, PEOPLE.rahul.email, DEV_PASSWORD);
        expect(validationPaths(refused)).toContain('newPassword');
        // Apps read the rule back from the message (PASSWORD_PROBLEM_MESSAGES); it is part of the contract.
        expect(passwordProblemsIn((refused.body as { details?: unknown }).details, 'newPassword')).toEqual(['same']);
        expect(JSON.stringify(refused.body)).toContain(PASSWORD_PROBLEM_MESSAGES.same);
        // the refusal did not burn the code
        expectOk(await reset(t, PEOPLE.rahul.email, NEW_PASSWORD), resetResponseSchema);
      });

      it('reset checks the code before the password: wrong or missing code is 401 CODE_INVALID, never 422', async () => {
        const t = target();
        const ask = (email: string, code: string) => reset(t, email, DEV_PASSWORD, code);
        // (a) no forgot ever asked, newPassword = the current password
        const noCode = await ask(PEOPLE.rahul.email, '000000');
        expectError(noCode, 401, 'CODE_INVALID');
        // (c) an unknown email answers identically
        const unknown = await ask('no.such.person@x.example', '000000');
        expectSameResponse(unknown, noCode);
        // (b) after forgot, a wrong code with newPassword = current password
        expectAccepted(await forgot(t, PEOPLE.rahul.email));
        expectError(await ask(PEOPLE.rahul.email, '000001'), 401, 'CODE_INVALID');
        // the right code still works afterwards (two wrong tries so far)
        expectOk(await reset(t, PEOPLE.rahul.email, NEW_PASSWORD), resetResponseSchema);
      });

      it('reset with a wrong code is 401 CODE_INVALID and five wrong lock it', async () => {
        const t = target();
        expectAccepted(await forgot(t, PEOPLE.rahul.email));
        for (let i = 1; i <= 4; i += 1) {
          expectError(await reset(t, PEOPLE.rahul.email, NEW_PASSWORD, '000000'), 401, 'CODE_INVALID');
        }
        expectError(await reset(t, PEOPLE.rahul.email, NEW_PASSWORD, '000000'), 429, 'CODE_LOCKED');
        expectError(await reset(t, PEOPLE.rahul.email, NEW_PASSWORD), 429, 'CODE_LOCKED');
        expectOk(await login(t, PEOPLE.rahul.email, DEV_PASSWORD), verifyResponseSchema);
      });

      it('reset marks an unverified email verified', async () => {
        const t = target();
        const w = who('lata.bose@x.example');
        await registerReq(t, w);
        expectAccepted(await forgot(t, w.email));
        const done = expectOk(await reset(t, w.email, NEW_PASSWORD), resetResponseSchema);
        expect(done.session.person.email).toBe(w.email);
        // no EMAIL_UNVERIFIED: the code proved the email
        expectOk(await login(t, w.email, NEW_PASSWORD), verifyResponseSchema);
        expectError(await login(t, w.email, w.password), 401, 'INVALID_CREDENTIALS');
      });

      it('change password needs the current one (401 INVALID_CREDENTIALS) and signs out other phones', async () => {
        const t = target();
        const other = await personSignIn(t, PEOPLE.rahul.email, DEVICE_B);
        const here = await personSignIn(t, PEOPLE.rahul.email, DEVICE_A);
        const change = (current: string, next: string, token = here.accessToken) =>
          post(t, '/v1/auth/password/change', { current, new: next }, token);

        expectError(await change('Wrong-Horse-Battery-1', NEW_PASSWORD), 401, 'INVALID_CREDENTIALS');
        expectError(await change(DEV_PASSWORD, DEV_PASSWORD), 422, 'VALIDATION');
        expectError(await post(t, '/v1/auth/password/change', { current: DEV_PASSWORD, new: NEW_PASSWORD }), 401, 'UNAUTHENTICATED');

        const done = expectOk(await change(DEV_PASSWORD, NEW_PASSWORD), changePasswordResponseSchema);
        expect(done.signedOutPhones).toBe(1);
        expectError(await refresh(t, other.refreshToken, DEVICE_B), 401, 'UNAUTHENTICATED');
        expectOk(await refresh(t, here.refreshToken, DEVICE_A), tokenPairSchema);
        expectOk(await login(t, PEOPLE.rahul.email, NEW_PASSWORD, DEVICE_B), verifyResponseSchema);
        expectError(await login(t, PEOPLE.rahul.email, DEV_PASSWORD, DEVICE_B), 401, 'INVALID_CREDENTIALS');
      });
    });

    describe('invitations by email', () => {
      it('an invitation is offered only to the person whose verified email matches', async () => {
        const t = target();
        const owner = await tokenFor(t, PEOPLE.rahul);
        const inv = expectOk(
          await invite(t, owner, {
            name: 'New Person',
            email: 'new@x.example',
            mobile: '9100000071',
            role: 'city_staff',
            plantIds: [],
          }),
          userSchema,
          201,
        );
        expect(inv.email).toBe('new@x.example');

        // someone else, with another email (and even the invited mobile), sees nothing and cannot accept
        const other = await registerAndVerify(t, who('other@x.example', { name: 'Other Person', mobile: '9100000071' }));
        expect(other.session.invitations).toEqual([]);
        expectError(await call(t, 'POST', `/v1/invitations/${inv.id}/accept`, { token: other.accessToken }), 404, 'NOT_FOUND');

        // the invited email proves itself first: until then it cannot even sign in
        const mine = who('new@x.example', { name: 'New Person', mobile: nextMobile() });
        await registerReq(t, mine);
        expectError(await login(t, mine.email, mine.password), 403, 'EMAIL_UNVERIFIED');
        const v = expectOk(await verifyEmail(t, mine.email), verifyResponseSchema);
        expect(v.session.invitations.map((i) => i.id)).toEqual([inv.id]);
        const access = expectOk(
          await call(t, 'POST', `/v1/invitations/${inv.id}/accept`, { token: v.accessToken }),
          tenantAccessSchema,
        );
        expect(access.tenantId).toBe(SAMPLE_WORLD.tenant.id);
      });

      it('invite refuses an email already in the business (409 EMAIL_EXISTS)', async () => {
        const t = target();
        const owner = await tokenFor(t, PEOPLE.rahul);
        for (const email of [PEOPLE.pooja.email, ' Pooja.Kapoor@ACME.example ']) {
          expectError(
            await invite(t, owner, { name: 'Pooja Again', email, mobile: '9100000072', role: 'city_staff', plantIds: [] }),
            409,
            'EMAIL_EXISTS',
          );
        }
      });
    });

    describe("the person's own mobile (a profile field, spec 5.1)", () => {
      const patchPerson = (t: ContractTarget, token: string | undefined, body: unknown) =>
        call(t, 'PATCH', '/v1/me/person', { body, ...(token ? { token } : {}) });
      /** The owner's view of one membership. */
      const memberRow = async (t: ContractTarget, owner: string, id: string) => {
        const list = expectOk(await call(t, 'GET', '/v1/users', { token: owner }), userSchema.array());
        const row = list.find((u) => u.id === id);
        if (!row) throw new Error(`user ${id} not in the list`);
        return row;
      };
      /** An email person invited to the sample business, who then joins it. */
      async function joinedMember(t: ContractTarget, owner: string, email: string, invitedMobile: string, ownMobile: string) {
        const inv = expectOk(
          await invite(t, owner, { name: 'Mira Das', email, mobile: invitedMobile, role: 'city_staff', plantIds: [] }),
          userSchema,
          201,
        );
        const v = await registerAndVerify(t, who(email, { name: 'Mira Das', mobile: ownMobile }));
        const access = expectOk(
          await call(t, 'POST', `/v1/invitations/${inv.id}/accept`, { token: v.accessToken }),
          tenantAccessSchema,
        );
        return { inv, v, access };
      }

      it("accepting an invitation takes the contact mobile from the person's profile, not the invite", async () => {
        const t = target();
        const owner = await tokenFor(t, PEOPLE.rahul);
        const own = nextMobile();
        const { inv } = await joinedMember(t, owner, 'mira.das@x.example', '9100000091', own);
        expect(inv.mobile).toBe('+919100000091');
        expect((await memberRow(t, owner, inv.id)).mobile).toBe(`+91${own}`);
      });

      it("PATCH /v1/me/person sets the person's mobile and every membership's contact number", async () => {
        const t = target();
        const owner = await tokenFor(t, PEOPLE.rahul);
        const { inv, v } = await joinedMember(t, owner, 'mira.das@x.example', '9100000092', nextMobile());
        const before = await memberRow(t, owner, inv.id);
        const next = nextMobile();
        const res = expectOk(await patchPerson(t, v.accessToken, { mobile: ` ${next} ` }), personSchema);
        expect(res).toEqual({ id: v.session.person.id, mobile: `+91${next}`, email: 'mira.das@x.example', name: 'Mira Das' });
        const session = expectOk(await call(t, 'GET', '/v1/session', { token: v.accessToken }), sessionSchema);
        expect(session.person.mobile).toBe(`+91${next}`);
        const after = await memberRow(t, owner, inv.id);
        expect(after.mobile).toBe(`+91${next}`);
        expect(after.version).toBeGreaterThan(before.version);
      });

      it('PATCH /v1/me/person also takes the business token (a person route)', async () => {
        const t = target();
        const owner = await tokenFor(t, PEOPLE.rahul);
        const { inv, access } = await joinedMember(t, owner, 'mira.das@x.example', '9100000093', nextMobile());
        const next = nextMobile();
        expectOk(await patchPerson(t, access.accessToken, { mobile: next }), personSchema);
        expect((await memberRow(t, owner, inv.id)).mobile).toBe(`+91${next}`);
      });

      it('PATCH /v1/me/person refuses a bad number (422 VALIDATION on mobile) and an anonymous caller (401)', async () => {
        const t = target();
        const me = await registerAndVerify(t, who('nina.rao@x.example'));
        for (const mobile of ['12345', '5100000000', '']) {
          expect(validationPaths(await patchPerson(t, me.accessToken, { mobile }))).toContain('mobile');
        }
        expect(validationPaths(await patchPerson(t, me.accessToken, {}))).toContain('mobile');
        expectError(await patchPerson(t, undefined, { mobile: nextMobile() }), 401, 'UNAUTHENTICATED');
        const session = expectOk(await call(t, 'GET', '/v1/session', { token: me.accessToken }), sessionSchema);
        expect(session.person.mobile).toBe(me.session.person.mobile);
      });

      it('a mobile typed on the profile is never identity: phone sign-in with it is another person, and phone-era invites to it are not offered', async () => {
        const t = target();
        const owner = await tokenFor(t, PEOPLE.rahul);
        const M = nextMobile();
        const phoneEra = expectOk(
          await invite(t, owner, { name: 'Phone Era', mobile: M, role: 'city_staff', plantIds: [] }),
          userSchema,
          201,
        );
        // a seeded person (whose own mobile counts as proven) types someone else's number
        const pooja = await personSignIn(t, PEOPLE.pooja.email);
        expectOk(await patchPerson(t, pooja.accessToken, { mobile: M }), personSchema);
        const again = await personSignIn(t, PEOPLE.pooja.email, DEVICE_B);
        expect(again.session.invitations).toEqual([]);
        expectError(await call(t, 'POST', `/v1/invitations/${phoneEra.id}/accept`, { token: again.accessToken }), 404, 'NOT_FOUND');
        const byPhone = await personSignInByPhone(t, `+91${M}`, DEVICE_B);
        expect(byPhone.session.person.id).not.toBe(pooja.session.person.id);
        expect(byPhone.session.invitations.map((i) => i.id)).toEqual([phoneEra.id]);
      });
    });

    describe('verify codes are bound to the phone that asked', () => {
      it('verify-email from another phone is 401 CODE_INVALID and does not burn the owner attempts', async () => {
        const t = target();
        const w = who('mina.rao@x.example');
        await registerReq(t, w, DEVICE_A);
        for (let i = 0; i < 6; i += 1) expectError(await verifyEmail(t, w.email, DEV_EMAIL_CODE, DEVICE_B), 401, 'CODE_INVALID');
        expectError(await verifyEmail(t, w.email, '000000', DEVICE_B), 401, 'CODE_INVALID');
        expectOk(await verifyEmail(t, w.email, DEV_EMAIL_CODE, DEVICE_A), verifyResponseSchema);
      });

      it('an attacker re-registering a pending email cannot get the victim into an account with the attacker password', async () => {
        const t = target();
        const victim = who('nila.sen@x.example', { name: 'Nila Sen', password: PASSWORD });
        const attacker = who('nila.sen@x.example', { name: 'Not Nila', password: NEW_PASSWORD });
        await registerReq(t, victim, DEVICE_A);
        t.clock.advance(MINUTE);
        await registerReq(t, attacker, DEVICE_B);
        // the code now mailed belongs to the attacker's phone
        expectError(await verifyEmail(t, victim.email, DEV_EMAIL_CODE, DEVICE_A), 401, 'CODE_INVALID');
        // the victim registers again on their phone and verifies there: only their password works
        await registerReq(t, victim, DEVICE_A);
        expectOk(await verifyEmail(t, victim.email, DEV_EMAIL_CODE, DEVICE_A), verifyResponseSchema);
        expectError(await login(t, victim.email, attacker.password, DEVICE_B), 401, 'INVALID_CREDENTIALS');
        expectOk(await login(t, victim.email, victim.password, DEVICE_A), verifyResponseSchema);
      });

      it('the attacker can verify their own registration on their own phone', async () => {
        const t = target();
        const w = who('omar.bhat@x.example');
        await registerReq(t, w, DEVICE_A);
        await registerReq(t, { ...w, password: NEW_PASSWORD }, DEVICE_B);
        expectOk(await verifyEmail(t, w.email, DEV_EMAIL_CODE, DEVICE_B), verifyResponseSchema);
      });

      it('resend from another phone answers as for an unknown email and sends nothing', async () => {
        const t = target();
        const w = who('pia.das@x.example');
        const unknown = 'nobody.here@x.example';
        await registerReq(t, w, DEVICE_A);
        t.clock.advance(30 * SECOND);
        const sequence = async (email: string) => {
          const out = [seen(await resend(t, email, DEVICE_B))];
          out.push(seen(await resend(t, email, DEVICE_B)));
          t.clock.advance(29 * SECOND);
          out.push(seen(await resend(t, email, DEVICE_B)));
          t.clock.advance(SECOND);
          out.push(seen(await resend(t, email, DEVICE_B)));
          return out;
        };
        const known = await sequence(w.email);
        expect(known.map((r) => r.status)).toEqual([202, 429, 429, 202]);
        expect(await sequence(unknown)).toEqual(known);
        // nothing was rebound: the registering phone's code still works, the other phone's does not
        expectError(await verifyEmail(t, w.email, DEV_EMAIL_CODE, DEVICE_B), 401, 'CODE_INVALID');
        expectOk(await verifyEmail(t, w.email, DEV_EMAIL_CODE, DEVICE_A), verifyResponseSchema);
      });
    });

    describe('decoy codes: wrong-code answers never tell which emails have accounts', () => {
      /** Five wrong codes, then (10 min later) one more: what a client sees of each. */
      async function wrongTries(t: ContractTarget, ask: (code: string) => Promise<{ status: number; body: unknown; headers: Record<string, string> }>) {
        const out = [];
        for (let i = 0; i < 5; i += 1) out.push(seen(await ask(`00000${i}`)));
        t.clock.advance(10 * MINUTE);
        out.push(seen(await ask('000009')));
        t.clock.advance(-10 * MINUTE); // restore, so the next sequence starts at the same time
        return out;
      }

      it('reset: a known and an unknown email answer five wrong codes and the expiry alike', async () => {
        const t = target();
        const unknown = 'no.such.person@x.example';
        expectAccepted(await forgot(t, PEOPLE.rahul.email));
        expectAccepted(await forgot(t, unknown));
        const known = await wrongTries(t, (code) => reset(t, PEOPLE.rahul.email, NEW_PASSWORD, code));
        const none = await wrongTries(t, (code) => reset(t, unknown, NEW_PASSWORD, code));
        expect(known.map((r) => [r.status, (r.body as { code?: string }).code])).toEqual([
          [401, 'CODE_INVALID'],
          [401, 'CODE_INVALID'],
          [401, 'CODE_INVALID'],
          [401, 'CODE_INVALID'],
          [429, 'CODE_LOCKED'],
          [429, 'CODE_LOCKED'],
        ]);
        expect(none).toEqual(known);
      });

      it('reset: an unlocked code at 10:00 is CODE_EXPIRED for a known and an unknown email alike', async () => {
        const t = target();
        const unknown = 'no.such.person@x.example';
        expectAccepted(await forgot(t, PEOPLE.rahul.email));
        expectAccepted(await forgot(t, unknown));
        t.clock.advance(10 * MINUTE);
        const known = seen(await reset(t, PEOPLE.rahul.email, NEW_PASSWORD, '000001'));
        expect(known).toMatchObject({ status: 401, body: { code: 'CODE_EXPIRED' } });
        expect(seen(await reset(t, unknown, NEW_PASSWORD, '000001'))).toEqual(known);
      });

      it('verify-email: register for a verified email and for a new one, then five wrong codes: the same answers', async () => {
        const t = target();
        const fresh = who('sona.pal@x.example');
        expectOk(await registerReq(t, who(PEOPLE.rahul.email, { name: 'Someone Else' })), registerResponseSchema, 201);
        expectOk(await registerReq(t, fresh), registerResponseSchema, 201);
        const known = await wrongTries(t, (code) => verifyEmail(t, PEOPLE.rahul.email, code));
        const none = await wrongTries(t, (code) => verifyEmail(t, fresh.email, code));
        expect(none.map((r) => [r.status, (r.body as { code?: string }).code])).toEqual([
          [401, 'CODE_INVALID'],
          [401, 'CODE_INVALID'],
          [401, 'CODE_INVALID'],
          [401, 'CODE_INVALID'],
          [429, 'CODE_LOCKED'],
          [429, 'CODE_LOCKED'],
        ]);
        expect(known).toEqual(none);
        // the verified account is untouched: its password still signs in
        expectOk(await login(t, PEOPLE.rahul.email, DEV_PASSWORD), verifyResponseSchema);
      });

      it('resend after 4 wrong codes renews the code for a verified email and a new one alike', async () => {
        const t = target();
        const fresh = who('uma.sethi@x.example');
        const run = async (email: string, w: Who) => {
          await registerReq(t, w);
          for (let i = 0; i < 4; i += 1) await verifyEmail(t, email, `00000${i}`);
          t.clock.advance(30 * SECOND);
          const out = [seen(await resend(t, email))];
          out.push(seen(await verifyEmail(t, email, '000009')));
          t.clock.advance(-30 * SECOND);
          return out;
        };
        const none = await run(fresh.email, fresh);
        expect(none.map((r) => r.status)).toEqual([202, 401]);
        expect(await run(PEOPLE.rahul.email, who(PEOPLE.rahul.email, { name: 'Someone Else' }))).toEqual(none);
      });

      it('resend at 9 minutes gives a verified email and a new one a fresh 10 minutes alike', async () => {
        const t = target();
        const fresh = who('vera.kaul@x.example');
        const run = async (email: string, w: Who) => {
          await registerReq(t, w);
          t.clock.advance(9 * MINUTE);
          const out = [seen(await resend(t, email))];
          t.clock.advance(2 * MINUTE);
          out.push(seen(await verifyEmail(t, email, '000009')));
          t.clock.advance(-11 * MINUTE);
          return out;
        };
        const none = await run(fresh.email, fresh);
        expect(none.map((r) => [r.status, (r.body as { code?: string } | null)?.code ?? null])).toEqual([
          [202, null],
          [401, 'CODE_INVALID'],
        ]);
        expect(await run(PEOPLE.rahul.email, who(PEOPLE.rahul.email, { name: 'Someone Else' }))).toEqual(none);
      });

      it('another phone that asks for a resend of a pending email sees what it sees for an unknown email, wrong codes included', async () => {
        const t = target();
        const pending = who('wren.das@x.example');
        const unknown = 'nobody.here@x.example';
        await registerReq(t, pending, DEVICE_A);
        t.clock.advance(30 * SECOND);
        const run = async (email: string) => {
          const out = [seen(await resend(t, email, DEVICE_B))];
          for (let i = 0; i < 6; i += 1) out.push(seen(await verifyEmail(t, email, `00000${i}`, DEVICE_B)));
          return out;
        };
        const other = await run(pending.email);
        expect(await run(unknown)).toEqual(other);
        expect(other.slice(1).map((r) => r.status)).toEqual([401, 401, 401, 401, 429, 429]);
        // the registering phone's real code is untouched
        expectOk(await verifyEmail(t, pending.email, DEV_EMAIL_CODE, DEVICE_A), verifyResponseSchema);
      });

      it('verify-email: at 10:00 the code of a verified email and of a new one is CODE_EXPIRED alike', async () => {
        const t = target();
        const fresh = who('tara.ghosh@x.example');
        await registerReq(t, who(PEOPLE.rahul.email, { name: 'Someone Else' }));
        await registerReq(t, fresh);
        t.clock.advance(10 * MINUTE);
        const none = seen(await verifyEmail(t, fresh.email, '000001'));
        expect(none).toMatchObject({ status: 401, body: { code: 'CODE_EXPIRED' } });
        expect(seen(await verifyEmail(t, PEOPLE.rahul.email, '000001'))).toEqual(none);
      });
    });

    describe('mobile is never identity', () => {
      const M = '9100000081';
      const phoneInvite = (t: ContractTarget, owner: string) =>
        invite(t, owner, { name: 'Phone Era', mobile: M, role: 'city_staff', plantIds: [] });

      it('an email person registered with the invited mobile does not see or accept a phone-era invitation', async () => {
        const t = target();
        const owner = await tokenFor(t, PEOPLE.rahul);
        const inv = expectOk(await phoneInvite(t, owner), userSchema, 201);
        const squatter = await registerAndVerify(t, who('quinn.roy@x.example', { mobile: M }));
        expect(squatter.session.invitations).toEqual([]);
        expectError(await call(t, 'POST', `/v1/invitations/${inv.id}/accept`, { token: squatter.accessToken }), 404, 'NOT_FOUND');
        // the real holder of the number, signing in by phone, is offered it
        const real = await personSignInByPhone(t, `+91${M}`, DEVICE_B);
        expect(real.session.invitations.map((i) => i.id)).toEqual([inv.id]);
      });

      it('phone sign-in with a mobile an email person registered with makes a different, email-less person', async () => {
        const t = target();
        const mine = await registerAndVerify(t, who('rita.jain@x.example', { mobile: M }));
        const phone = await personSignInByPhone(t, `+91${M}`, DEVICE_B);
        expect(phone.session.person.id).not.toBe(mine.session.person.id);
        expect(phone.session.person.email ?? null).toBeNull();
        const again = expectOk(await login(t, 'rita.jain@x.example', PASSWORD), verifyResponseSchema);
        expect(again.session.person).toMatchObject({ id: mine.session.person.id, email: 'rita.jain@x.example', name: 'Asha Verma' });
      });
    });
  });
}

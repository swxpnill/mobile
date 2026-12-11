import { describe, expect, it } from 'vitest';
import {
  SAMPLE_WORLD,
  meSchema,
  metaSchema,
  tenantAccessSchema,
  tokenPairSchema,
  userSchema,
} from '@tonnage/shared';
import {
  DAY,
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
  newKey,
  signIn,
  personSignIn,
  ownerEmailOf,
  tokenFor,
  useTarget,
} from '../harness.ts';

/** Refresh into the sample world's business (every case here signs in to it). */
const refresh = (t: ContractTarget, refreshToken: string, deviceId = DEVICE_A) =>
  call(t, 'POST', '/v1/auth/refresh', { body: { refreshToken, deviceId, tenantId: SAMPLE_WORLD.tenant.id } });

export function register(factory: TargetFactory): void {
  describe('contract: auth', () => {
    const target = useTarget(factory);

    describe('meta', () => {
      it('GET /v1/meta is public and reports a non-empty apiVersion string', async () => {
        const meta = expectOk(await call(target(), 'GET', '/v1/meta'), metaSchema);
        expect(typeof meta.apiVersion).toBe('string');
        expect(meta.apiVersion.length).toBeGreaterThan(0);
      });
    });

    describe('sign-in (email; phone OTP removed in TON-65)', () => {
      it('the phone routes are gone: request-code and verify → 404', async () => {
        const t = target();
        const code = await call(t, 'POST', '/v1/auth/request-code', { body: { mobile: PEOPLE.rahul.mobile } });
        expect(code.status).toBe(404);
        const verify = await call(t, 'POST', '/v1/auth/verify', {
          body: { mobile: PEOPLE.rahul.mobile, code: '123456', deviceId: DEVICE_A },
        });
        expect(verify.status).toBe(404);
      });

      it('deactivated user → login 200 but that business is no longer listed', async () => {
        const t = target();
        const owner = await tokenFor(t, PEOPLE.rahul);
        expectOk(
          await call(t, 'POST', `/v1/users/${PEOPLE.anil.id}/deactivate`, { token: owner }),
          userSchema,
        );
        const v = await personSignIn(t, PEOPLE.anil.email);
        expect(v.session.tenants).toEqual([]);
      });

      it('login answers a person token and the session; the business is entered separately', async () => {
        const t = target();
        const other = await t.fixtures.createTenant('Bansal Metals');
        const otherOwner = await tokenFor(t, { email: ownerEmailOf(other) });
        const inv = expectOk(
          await call(t, 'POST', '/v1/users', {
            token: otherOwner,
            idempotencyKey: newKey(),
            body: {
              name: 'Rahul A',
              email: PEOPLE.rahul.email,
              mobile: PEOPLE.rahul.mobile,
              role: 'city_staff',
              plantIds: [],
            },
          }),
          userSchema,
          201,
        );

        const v = await personSignIn(t, PEOPLE.rahul.email);
        expect(v.tenantId).toBeNull();
        expect(v.session.tenants.map((m) => m.tenantName)).toEqual(['Acme Group']);
        expect(v.session.invitations.map((i) => i.tenantName)).toEqual(['Bansal Metals']);
        expectOk(await call(t, 'POST', `/v1/invitations/${inv.id}/accept`, { token: v.accessToken }), tenantAccessSchema);

        const access = expectOk(
          await call(t, 'POST', '/v1/session/tenant', { token: v.accessToken, body: { tenantId: other.tenantId } }),
          tenantAccessSchema,
        );
        const me = expectOk(await call(t, 'GET', '/v1/me', { token: access.accessToken }), meSchema);
        expect(me.tenant).toEqual({ id: other.tenantId, name: 'Bansal Metals' });
        expect(me.role).toBe('city_staff');
      });
    });

    describe('tokens', () => {
      it('refresh rotates: new pair works; old token then 401 after 30 s', async () => {
        const t = target();
        const p1 = await signIn(t, PEOPLE.rahul.email);
        const p2 = expectOk(await refresh(t, p1.refreshToken), tokenPairSchema);
        expect(p2.refreshToken).not.toBe(p1.refreshToken);
        expectOk(await call(t, 'GET', '/v1/me', { token: p2.accessToken }), meSchema);
        t.clock.advance(31 * SECOND);
        expectError(await refresh(t, p1.refreshToken), 401, 'UNAUTHENTICATED');
      });

      it('Review Focus 3: same old refresh twice within 30 s → identical new pair', async () => {
        const t = target();
        const p1 = await signIn(t, PEOPLE.rahul.email);
        const first = expectOk(await refresh(t, p1.refreshToken), tokenPairSchema);
        t.clock.advance(10 * SECOND);
        const retry = expectOk(await refresh(t, p1.refreshToken), tokenPairSchema);
        expect(retry).toEqual(first);
        expectOk(await call(t, 'GET', '/v1/me', { token: retry.accessToken }), meSchema);
      });

      it('Review Focus 3: reuse after grace → 401 and the newer refresh token is also revoked', async () => {
        const t = target();
        const p1 = await signIn(t, PEOPLE.rahul.email);
        const p2 = expectOk(await refresh(t, p1.refreshToken), tokenPairSchema);
        t.clock.advance(30 * SECOND);
        expectError(await refresh(t, p1.refreshToken), 401, 'UNAUTHENTICATED');
        expectError(await refresh(t, p2.refreshToken), 401, 'UNAUTHENTICATED');
      });

      it('reuse detection revokes that device only, not the person’s other devices or other users', async () => {
        const t = target();
        const phone = await signIn(t, PEOPLE.rahul.email, DEVICE_A);
        const tablet = await signIn(t, PEOPLE.rahul.email, DEVICE_B);
        const pooja = await signIn(t, PEOPLE.pooja.email, DEVICE_A);
        expectOk(await refresh(t, phone.refreshToken), tokenPairSchema);
        t.clock.advance(31 * SECOND);
        expectError(await refresh(t, phone.refreshToken), 401, 'UNAUTHENTICATED');
        expectOk(await refresh(t, tablet.refreshToken, DEVICE_B), tokenPairSchema);
        expectOk(await refresh(t, pooja.refreshToken), tokenPairSchema);
      });

      it('refresh from a different deviceId → 401', async () => {
        const t = target();
        const p1 = await signIn(t, PEOPLE.rahul.email, DEVICE_A);
        expectError(await refresh(t, p1.refreshToken, DEVICE_B), 401, 'UNAUTHENTICATED');
      });

      it('access token rejected after 15 min → 401 UNAUTHENTICATED; refresh still works', async () => {
        const t = target();
        const p1 = await signIn(t, PEOPLE.rahul.email);
        t.clock.advance(15 * MINUTE - SECOND);
        expectOk(await call(t, 'GET', '/v1/me', { token: p1.accessToken }), meSchema);
        t.clock.advance(SECOND);
        expectError(
          await call(t, 'GET', '/v1/me', { token: p1.accessToken }),
          401,
          'UNAUTHENTICATED',
        );
        const p2 = expectOk(await refresh(t, p1.refreshToken), tokenPairSchema);
        expectOk(await call(t, 'GET', '/v1/me', { token: p2.accessToken }), meSchema);
      });

      it('refresh token lasts 60 days from its last use (rolling)', async () => {
        const t = target();
        const p1 = await signIn(t, PEOPLE.rahul.email);
        t.clock.advance(59 * DAY);
        const p2 = expectOk(await refresh(t, p1.refreshToken), tokenPairSchema);
        t.clock.advance(59 * DAY);
        const p3 = expectOk(await refresh(t, p2.refreshToken), tokenPairSchema);
        t.clock.advance(60 * DAY);
        expectError(await refresh(t, p3.refreshToken), 401, 'UNAUTHENTICATED');
      });

      it('sign-out → 204; that refresh token no longer works', async () => {
        const t = target();
        const p1 = await signIn(t, PEOPLE.rahul.email);
        const out = await call(t, 'POST', '/v1/auth/sign-out', {
          body: { refreshToken: p1.refreshToken },
        });
        expect(out.status).toBe(204);
        expectError(await refresh(t, p1.refreshToken), 401, 'UNAUTHENTICATED');
      });
    });
  });
}

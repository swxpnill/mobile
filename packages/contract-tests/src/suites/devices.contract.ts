import { describe, expect, it } from 'vitest';
import { SAMPLE_WORLD, deviceListSchema, tokenPairSchema, type TokenPair } from '@tonnage/shared';
import {
  DEVICE_A,
  DEVICE_B,
  PEOPLE,
  RANDOM_ID,
  SECOND,
  type ContractTarget,
  type TargetFactory,
  call,
  expectError,
  expectOk,
  personSignIn,
  signIn,
  useTarget,
} from '../harness.ts';
import { phone, sync } from './sync.contract.ts';

const TENANT = SAMPLE_WORLD.tenant.id;

const devices = async (t: ContractTarget, token: string) =>
  expectOk(await call(t, 'GET', '/v1/devices', { token }), deviceListSchema).items;

const refresh = (
  t: ContractTarget,
  refreshToken: string,
  deviceId: string,
  extra: Record<string, unknown> = {},
) =>
  call(t, 'POST', '/v1/auth/refresh', {
    body: { refreshToken, deviceId, tenantId: TENANT, ...extra },
  });

/** Signs in on a phone and names it, as the app does (verify with `deviceName`). */
async function signInNamed(
  t: ContractTarget,
  mobile: string,
  deviceId: string,
  deviceName?: string,
): Promise<TokenPair> {
  if (deviceName === undefined) return signIn(t, mobile, deviceId);
  expect((await call(t, 'POST', '/v1/auth/request-code', { body: { mobile } })).status).toBe(200);
  const v = await call(t, 'POST', '/v1/auth/verify', {
    body: { mobile, code: '123456', deviceId, deviceName },
  });
  expect(v.status, JSON.stringify(v.body)).toBe(200);
  return signIn(t, mobile, deviceId);
}

/** A sync-scoped pair for a person on a phone (TON-62 PR 2: sync while the app is locked). */
async function syncPair(t: ContractTarget, mobile: string, deviceId = DEVICE_A) {
  const full = await signIn(t, mobile, deviceId);
  return expectOk(
    await refresh(t, full.refreshToken, deviceId, { scope: 'sync' }),
    tokenPairSchema,
  );
}

export function register(factory: TargetFactory): void {
  describe('contract: devices', () => {
    const target = useTarget(factory);

    it('lists only my phones and marks the calling one current', async () => {
      const t = target();
      const a = await signInNamed(t, PEOPLE.rahul.mobile, DEVICE_A, 'Test Phone A');
      await signIn(t, PEOPLE.rahul.mobile, DEVICE_B);
      await signIn(t, PEOPLE.pooja.mobile, DEVICE_A);
      const items = await devices(t, a.accessToken);
      expect(items.map((d) => d.id).sort()).toEqual([DEVICE_A, DEVICE_B].sort());
      expect(items.filter((d) => d.current).map((d) => d.id)).toEqual([DEVICE_A]);
      expect(items.find((d) => d.id === DEVICE_A)?.name).toBe('Test Phone A');
      expect(items.find((d) => d.id === DEVICE_B)?.name).toBeNull();
    });

    it("another person's phone is 404", async () => {
      const t = target();
      const rahul = await signIn(t, PEOPLE.rahul.mobile, DEVICE_A);
      await signIn(t, PEOPLE.pooja.mobile, DEVICE_B);
      expectError(
        await call(t, 'DELETE', `/v1/devices/${DEVICE_B}`, { token: rahul.accessToken }),
        404,
        'NOT_FOUND',
      );
      expectError(
        await call(t, 'DELETE', `/v1/devices/${RANDOM_ID}`, { token: rahul.accessToken }),
        404,
        'NOT_FOUND',
      );
    });

    it('signing out another phone refuses its next refresh', async () => {
      const t = target();
      const a = await signIn(t, PEOPLE.rahul.mobile, DEVICE_A);
      const b = await signIn(t, PEOPLE.rahul.mobile, DEVICE_B);
      expect(
        (await call(t, 'DELETE', `/v1/devices/${DEVICE_B}`, { token: a.accessToken })).status,
      ).toBe(204);
      expectError(await refresh(t, b.refreshToken, DEVICE_B), 401, 'UNAUTHENTICATED');
      expectOk(await refresh(t, a.refreshToken, DEVICE_A), tokenPairSchema);
      expect((await devices(t, a.accessToken)).map((d) => d.id)).toEqual([DEVICE_A]);
    });

    it('delete is idempotent', async () => {
      const t = target();
      const a = await signIn(t, PEOPLE.rahul.mobile, DEVICE_A);
      await signIn(t, PEOPLE.rahul.mobile, DEVICE_B);
      expect(
        (await call(t, 'DELETE', `/v1/devices/${DEVICE_B}`, { token: a.accessToken })).status,
      ).toBe(204);
      expect(
        (await call(t, 'DELETE', `/v1/devices/${DEVICE_B}`, { token: a.accessToken })).status,
      ).toBe(204);
    });

    it('a signed-out phone that verifies again is listed again', async () => {
      const t = target();
      const a = await signIn(t, PEOPLE.rahul.mobile, DEVICE_A);
      await signIn(t, PEOPLE.rahul.mobile, DEVICE_B);
      await call(t, 'DELETE', `/v1/devices/${DEVICE_B}`, { token: a.accessToken });
      t.clock.advance(31 * SECOND);
      await signIn(t, PEOPLE.rahul.mobile, DEVICE_B);
      expect((await devices(t, a.accessToken)).map((d) => d.id).sort()).toEqual(
        [DEVICE_A, DEVICE_B].sort(),
      );
    });

    it('deviceName is validated', async () => {
      const t = target();
      const mobile = PEOPLE.rahul.mobile;
      expect((await call(t, 'POST', '/v1/auth/request-code', { body: { mobile } })).status).toBe(
        200,
      );
      const res = await call(t, 'POST', '/v1/auth/verify', {
        body: { mobile, code: '123456', deviceId: DEVICE_A, deviceName: 'x'.repeat(61) },
      });
      const body = expectError(res, 422, 'VALIDATION');
      expect(JSON.stringify(body.details)).toContain('deviceName');
    });

    it('person and business tokens both work on the devices routes', async () => {
      const t = target();
      const person = await personSignIn(t, PEOPLE.rahul.mobile, DEVICE_A);
      const business = await signIn(t, PEOPLE.rahul.mobile, DEVICE_A);
      expect((await devices(t, person.accessToken)).length).toBe(1);
      expect((await devices(t, business.accessToken)).length).toBe(1);
    });

    describe('sync scope', () => {
      it('a sync-scoped token pushes and pulls', async () => {
        const t = target();
        const pair = await syncPair(t, PEOPLE.rohit.mobile);
        expect(pair.scope).toBe('sync');
        expect(pair.tenantId).toBe(TENANT);
        expect(
          (await call(t, 'GET', '/v1/supervisor/tasks', { token: pair.accessToken })).status,
        ).toBe(200);
        expect(
          (await call(t, 'GET', '/v1/supervisor/done-today', { token: pair.accessToken })).status,
        ).toBe(200);
        const pushed = await sync(t, pair.accessToken, [
          phone(RANDOM_ID, () => t.clock.now()).atGate(),
        ]);
        expect(pushed.status, JSON.stringify(pushed.body)).toBe(200);
      });

      it('a sync-scoped token is refused elsewhere', async () => {
        const t = target();
        const pair = await syncPair(t, PEOPLE.rohit.mobile);
        for (const path of [
          '/v1/orders',
          '/v1/me',
          '/v1/brokers/dues',
          '/v1/devices',
          '/v1/session',
        ]) {
          expectError(await call(t, 'GET', path, { token: pair.accessToken }), 401, 'SCOPE');
        }
      });

      it('sync scope needs a capture role', async () => {
        const t = target();
        for (const who of [PEOPLE.pooja, PEOPLE.kavya]) {
          const full = await signIn(t, who.mobile, DEVICE_A);
          expectError(
            await refresh(t, full.refreshToken, DEVICE_A, { scope: 'sync' }),
            403,
            'FORBIDDEN',
          );
        }
      });

      it('sync scope needs tenantId', async () => {
        const t = target();
        const full = await signIn(t, PEOPLE.rohit.mobile, DEVICE_A);
        const res = await call(t, 'POST', '/v1/auth/refresh', {
          body: { refreshToken: full.refreshToken, deviceId: DEVICE_A, scope: 'sync' },
        });
        expectError(res, 422, 'VALIDATION');
      });

      it('a sync refresh rotates like any other', async () => {
        const t = target();
        const full = await signIn(t, PEOPLE.rohit.mobile, DEVICE_A);
        const next = expectOk(
          await refresh(t, full.refreshToken, DEVICE_A, { scope: 'sync' }),
          tokenPairSchema,
        );
        t.clock.advance(31 * SECOND);
        expectError(
          await refresh(t, full.refreshToken, DEVICE_A, { scope: 'sync' }),
          401,
          'UNAUTHENTICATED',
        );
        expectError(await refresh(t, next.refreshToken, DEVICE_A), 401, 'UNAUTHENTICATED');
      });

      it("a signed-out phone's sync refresh is refused", async () => {
        const t = target();
        const other = await signIn(t, PEOPLE.rohit.mobile, DEVICE_B);
        const full = await signIn(t, PEOPLE.rohit.mobile, DEVICE_A);
        expect(
          (await call(t, 'DELETE', `/v1/devices/${DEVICE_A}`, { token: other.accessToken })).status,
        ).toBe(204);
        expectError(
          await refresh(t, full.refreshToken, DEVICE_A, { scope: 'sync' }),
          401,
          'UNAUTHENTICATED',
        );
      });
    });
  });
}

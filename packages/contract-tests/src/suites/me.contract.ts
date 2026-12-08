import { describe, expect, it } from 'vitest';
import { meSchema, validationDetailsSchema } from '@tonnage/shared';
import {
  DEVICE_B,
  PEOPLE,
  PLANT,
  SECOND,
  type TargetFactory,
  call,
  expectError,
  expectOk,
  signIn,
  tokenFor,
  useTarget,
} from '../harness.ts';

export function register(factory: TargetFactory): void {
  describe('contract: me', () => {
    const target = useTarget(factory);

    it('GET /v1/me shape matches meSchema; default unitBasis "mt"; tenant and plants included', async () => {
      const t = target();
      const owner = expectOk(
        await call(t, 'GET', '/v1/me', { token: await tokenFor(t, PEOPLE.rahul) }),
        meSchema,
      );
      expect(owner).toMatchObject({
        id: PEOPLE.rahul.id,
        mobile: '+919100000012',
        role: 'owner',
        plantIds: [],
        preferences: { unitBasis: 'mt' },
        tenant: { name: 'Acme Group' },
      });
      const rohit = expectOk(
        await call(t, 'GET', '/v1/me', { token: await tokenFor(t, PEOPLE.rohit) }),
        meSchema,
      );
      expect(rohit).toMatchObject({ role: 'supervisor', plantIds: [PLANT.birchwood] });
    });

    it('PATCH /v1/me/preferences { unitBasis: "kg" } persists across sign-in; "lb" → 422', async () => {
      const t = target();
      const first = await tokenFor(t, PEOPLE.rohit);
      const patched = expectOk(
        await call(t, 'PATCH', '/v1/me/preferences', { token: first, body: { unitBasis: 'kg' } }),
        meSchema,
      );
      expect(patched.preferences).toEqual({ unitBasis: 'kg' });

      t.clock.advance(30 * SECOND);
      const again = await signIn(t, PEOPLE.rohit.mobile, DEVICE_B); // a different phone
      const me = expectOk(await call(t, 'GET', '/v1/me', { token: again.accessToken }), meSchema);
      expect(me.preferences).toEqual({ unitBasis: 'kg' });

      const err = expectError(
        await call(t, 'PATCH', '/v1/me/preferences', { token: first, body: { unitBasis: 'lb' } }),
        422,
        'VALIDATION',
      );
      expect(validationDetailsSchema.parse(err.details)[0]?.path).toEqual(['unitBasis']);
    });

    it('unit basis is per user: Rohit switching to kg leaves Rahul on mt', async () => {
      const t = target();
      await call(t, 'PATCH', '/v1/me/preferences', {
        token: await tokenFor(t, PEOPLE.rohit),
        body: { unitBasis: 'kg' },
      });
      const owner = expectOk(
        await call(t, 'GET', '/v1/me', { token: await tokenFor(t, PEOPLE.rahul) }),
        meSchema,
      );
      expect(owner.preferences.unitBasis).toBe('mt');
    });

    it('every role may read and set its own preferences', async () => {
      const t = target();
      for (const who of [PEOPLE.rahul, PEOPLE.pooja, PEOPLE.kavya, PEOPLE.rohit]) {
        expectOk(
          await call(t, 'PATCH', '/v1/me/preferences', {
            token: await tokenFor(t, who),
            body: { unitBasis: 'kg' },
          }),
          meSchema,
        );
      }
    });
  });
}

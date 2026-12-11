import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { createTenantResponseSchema, meSchema, userSchema, validationDetailsSchema } from '@tonnage/shared';
import {
  DEVICE_B,
  INVITEE_PASSWORD,
  pickTenant,
  registerAndVerify,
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
      const again = await signIn(t, PEOPLE.rohit.email, DEVICE_B); // a different phone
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

    describe('PATCH /v1/me', () => {
      const patch = (t: ReturnType<typeof target>, token: string, body: unknown) =>
        call(t, 'PATCH', '/v1/me', { token, body });

      it('GET /v1/me carries email, designation and joinedAt', async () => {
        const t = target();
        const me = expectOk(await call(t, 'GET', '/v1/me', { token: await tokenFor(t, PEOPLE.rahul) }), meSchema);
        expect(me.email).toBe('rahul.mehta@acme.example');
        expect(me.designation).toBeNull();
        expect(me.joinedAt).not.toBeNull();
        expect(Number.isNaN(Date.parse(me.joinedAt!))).toBe(false);
      });

      it('saves name, mobile and designation, normalised, and GET returns them', async () => {
        const t = target();
        const token = await tokenFor(t, PEOPLE.rahul);
        const me = expectOk(
          await patch(t, token, { name: '  Rahul M. ', mobile: '+91 98261-00012', designation: 'Director' }),
          meSchema,
        );
        expect(me).toMatchObject({ name: 'Rahul M.', mobile: '+919826100012', designation: 'Director' });
        const again = expectOk(await call(t, 'GET', '/v1/me', { token }), meSchema);
        expect(again).toMatchObject({ name: 'Rahul M.', mobile: '+919826100012', designation: 'Director' });
      });

      it('an empty designation clears it', async () => {
        const t = target();
        const token = await tokenFor(t, PEOPLE.rahul);
        expectOk(await patch(t, token, { designation: 'Director' }), meSchema);
        const me = expectOk(await patch(t, token, { designation: '' }), meSchema);
        expect(me.designation).toBeNull();
      });

      it('refuses a bad name or mobile, an empty body and keys it does not own', async () => {
        const t = target();
        const token = await tokenFor(t, PEOPLE.rahul);
        for (const body of [{ name: 'R' }, { mobile: '12345' }, {}, { email: 'a@b.example' }, { role: 'owner' }]) {
          expectError(await patch(t, token, body), 422, 'VALIDATION');
        }
      });

      it('every role may edit itself', async () => {
        const t = target();
        for (const who of [PEOPLE.rohit, PEOPLE.kavya]) {
          const me = expectOk(
            await patch(t, await tokenFor(t, who), { designation: 'Shift lead' }),
            meSchema,
          );
          expect(me.designation).toBe('Shift lead');
        }
      });

      it('a person in two businesses shows the new name and mobile in both', async () => {
        const t = target();
        const v = await registerAndVerify(t, {
          name: 'Meera Kumar',
          email: 'meera@kumarsteels.example',
          mobile: '+919900000001',
          password: INVITEE_PASSWORD,
        });
        const first = expectOk(
          await call(t, 'POST', '/v1/tenants', { token: v.accessToken, body: { personName: 'Meera Kumar', tenantName: 'Kumar Steels' } }),
          createTenantResponseSchema,
          201,
        );
        const second = expectOk(
          await call(t, 'POST', '/v1/tenants', { token: v.accessToken, body: { personName: 'Meera Kumar', tenantName: 'Kumar Alloys' } }),
          createTenantResponseSchema,
          201,
        );
        expectOk(
          await patch(t, second.accessToken, { name: 'Meera K.', mobile: '+919900000077', designation: 'Founder' }),
          meSchema,
        );
        const back = await pickTenant(t, v.accessToken, first.tenant.id);
        const me = expectOk(await call(t, 'GET', '/v1/me', { token: back.accessToken }), meSchema);
        expect(me).toMatchObject({ name: 'Meera K.', mobile: '+919900000077', designation: 'Founder' });
      });

      it("the owner's user list shows a member's new name and mobile", async () => {
        const t = target();
        await patch(t, await tokenFor(t, PEOPLE.rohit), { name: 'Rohit S.', mobile: '+919826100014' });
        const list = expectOk(
          await call(t, 'GET', '/v1/users', { token: await tokenFor(t, PEOPLE.rahul) }),
          z.array(userSchema),
        );
        expect(list.find((u) => u.id === PEOPLE.rohit.id)).toMatchObject({
          name: 'Rohit S.',
          mobile: '+919826100014',
        });
      });
    });
  });
}

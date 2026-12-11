import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { companySchema, meSchema, userSchema, validationDetailsSchema } from '@tonnage/shared';
import {
  DEVICE_A,
  PEOPLE,
  PLANT,
  RANDOM_ID,
  type ContractTarget,
  type TargetFactory,
  call,
  expectError,
  expectOk,
  newKey,
  registerAndVerify,
  signUpAndJoin,
  signIn,
  ownerEmailOf,
  tokenFor,
  useTarget,
} from '../harness.ts';

const users = z.array(userSchema);

/** An invitee's email from the name and mobile, unless the case names one (TON-65: required). */
const emailFor = (body: { name?: unknown; mobile?: unknown }) =>
  `${String(body.name ?? 'x').toLowerCase().replace(/[^a-z]/g, '') || 'x'}.${String(body.mobile ?? '').replace(/\D/g, '').slice(-4)}@invitee.example`;

const invite = (t: ContractTarget, token: string, body: { name?: unknown; mobile?: unknown; email?: unknown; [k: string]: unknown }) =>
  call(t, 'POST', '/v1/users', { token, idempotencyKey: newKey(), body: { email: emailFor(body), ...body } });

async function userById(t: ContractTarget, token: string, id: string) {
  const list = expectOk(await call(t, 'GET', '/v1/users', { token }), users);
  const u = list.find((x) => x.id === id);
  if (!u) throw new Error(`user ${id} not in list`);
  return u;
}

export function register(factory: TargetFactory): void {
  describe('contract: users', () => {
    const target = useTarget(factory);

    describe('invite and the plant rule', () => {
      it('invite supervisor with 1 plant → 201 status invited; 0 or 2 plants → 422 PLANT_RULE', async () => {
        const t = target();
        const owner = await tokenFor(t, PEOPLE.rahul);
        const ok = expectOk(
          await invite(t, owner, {
            name: 'Naveen Nair',
            mobile: '9100000050',
            role: 'supervisor',
            plantIds: [PLANT.driftwood],
          }),
          userSchema,
          201,
        );
        expect(ok).toMatchObject({
          status: 'invited',
          active: true,
          plantIds: [PLANT.driftwood],
          version: 1,
        });
        for (const plantIds of [[], [PLANT.driftwood, PLANT.cedarwood]]) {
          expectError(
            await invite(t, owner, {
              name: 'S',
              mobile: '9100000051',
              role: 'supervisor',
              plantIds,
            }),
            422,
            'PLANT_RULE',
          );
        }
      });

      it('plant_head 2 plants ok, 0 plants → PLANT_RULE; city_staff or owner with a plant → 422 PLANT_RULE', async () => {
        const t = target();
        const owner = await tokenFor(t, PEOPLE.rahul);
        expectOk(
          await invite(t, owner, {
            name: 'PH',
            mobile: '9100000052',
            role: 'plant_head',
            plantIds: [PLANT.driftwood, PLANT.cedarwood],
          }),
          userSchema,
          201,
        );
        expectError(
          await invite(t, owner, {
            name: 'PH0',
            mobile: '9100000055',
            role: 'plant_head',
            plantIds: [],
          }),
          422,
          'PLANT_RULE',
        );
        for (const role of ['city_staff', 'owner']) {
          expectError(
            await invite(t, owner, {
              name: 'X',
              mobile: '9100000053',
              role,
              plantIds: [PLANT.driftwood],
            }),
            422,
            'PLANT_RULE',
          );
        }
      });

      it('Review Focus 2: Pooja’s email in any case → 409 EMAIL_EXISTS; her mobile with a new email is another person; "+91 91000 00099" stored as "+919100000099"', async () => {
        const t = target();
        const owner = await tokenFor(t, PEOPLE.rahul);
        for (const email of ['pooja.kapoor@acme.example', ' Pooja.Kapoor@ACME.example ']) {
          expectError(
            await invite(t, owner, { name: 'Pooja again', email, mobile: '9100000013', role: 'city_staff', plantIds: [] }),
            409,
            'EMAIL_EXISTS',
          );
        }
        // TON-65: the mobile is a contact number, never identity; two people may share one.
        const shared = expectOk(
          await invite(t, owner, { name: 'Pooja’s colleague', email: 'colleague@x.example', mobile: '09100000013', role: 'city_staff', plantIds: [] }),
          userSchema,
          201,
        );
        expect(shared.mobile).toBe('+919100000013');
        const created = expectOk(
          await invite(t, owner, {
            name: 'Neha',
            mobile: '+91 91000 00099',
            role: 'city_staff',
            plantIds: [],
          }),
          userSchema,
          201,
        );
        expect(created.mobile).toBe('+919100000099');
      });

      it('Review Focus 2: every typed shape of a number is stored the same; bad numbers rejected', async () => {
        const t = target();
        const owner = await tokenFor(t, PEOPLE.rahul);
        const shapes = ['+91 91000 00071', '9100000071', '09100000071', '919100000071'];
        for (const [n, mobile] of shapes.entries()) {
          const u = expectOk(
            await invite(t, owner, { name: 'Shape', email: `shape${n}@invitee.example`, mobile, role: 'city_staff', plantIds: [] }),
            userSchema,
            201,
          );
          expect(u.mobile).toBe('+919100000071');
        }
        for (const mobile of ['12345', '5826012345']) {
          const err = expectError(
            await invite(t, owner, { name: 'Bad', mobile, role: 'city_staff', plantIds: [] }),
            422,
            'VALIDATION',
          );
          expect(validationDetailsSchema.parse(err.details)[0]?.path).toEqual(['mobile']);
        }
      });

      it('plantIds from another tenant → 404', async () => {
        const t = target();
        const other = await t.fixtures.createTenant('Other Group');
        const owner = await tokenFor(t, PEOPLE.rahul);
        expectError(
          await invite(t, owner, {
            name: 'F',
            mobile: '9100000054',
            role: 'supervisor',
            plantIds: [other.plantId],
          }),
          404,
          'NOT_FOUND',
        );
      });

      it('city_staff cannot list or invite users → 403', async () => {
        const t = target();
        const pooja = await tokenFor(t, PEOPLE.pooja);
        expectError(await call(t, 'GET', '/v1/users', { token: pooja }), 403, 'FORBIDDEN');
        expectError(
          await invite(t, pooja, {
            name: 'X',
            mobile: '9100000056',
            role: 'city_staff',
            plantIds: [],
          }),
          403,
          'FORBIDDEN',
        );
      });
    });

    describe('roles and status', () => {
      it('change Rohit supervisor → city_staff with plantIds [] → plants cleared, he now sees all companies', async () => {
        const t = target();
        const owner = await tokenFor(t, PEOPLE.rahul);
        const before = await userById(t, owner, PEOPLE.rohit.id);
        const after = expectOk(
          await call(t, 'PATCH', `/v1/users/${PEOPLE.rohit.id}`, {
            token: owner,
            body: { role: 'city_staff', plantIds: [], version: before.version },
          }),
          userSchema,
        );
        expect(after).toMatchObject({
          role: 'city_staff',
          plantIds: [],
          version: before.version + 1,
        });
        const list = expectOk(
          await call(t, 'GET', '/v1/companies', { token: await tokenFor(t, PEOPLE.rohit) }),
          z.array(companySchema),
        );
        expect(list).toHaveLength(4);
      });

      it('role change that breaks the plant rule → 422 PLANT_RULE (supervisor → plant_head with no plants)', async () => {
        const t = target();
        const owner = await tokenFor(t, PEOPLE.rahul);
        expectError(
          await call(t, 'PATCH', `/v1/users/${PEOPLE.rohit.id}`, {
            token: owner,
            body: { role: 'plant_head', plantIds: [], version: 1 },
          }),
          422,
          'PLANT_RULE',
        );
      });

      it('PATCH user with a stale version → 409 STALE', async () => {
        const t = target();
        const owner = await tokenFor(t, PEOPLE.rahul);
        expectError(
          await call(t, 'PATCH', `/v1/users/${PEOPLE.rohit.id}`, {
            token: owner,
            body: { name: 'R', version: 9 },
          }),
          409,
          'STALE',
        );
      });

      it('Review Focus 1: Rahul deactivates himself → 409 LAST_OWNER; demote → 409 LAST_OWNER; with a second owner, allowed', async () => {
        const t = target();
        const owner = await tokenFor(t, PEOPLE.rahul);
        expectError(
          await call(t, 'POST', `/v1/users/${PEOPLE.rahul.id}/deactivate`, { token: owner }),
          409,
          'LAST_OWNER',
        );
        expectError(
          await call(t, 'PATCH', `/v1/users/${PEOPLE.rahul.id}`, {
            token: owner,
            body: { role: 'city_staff', version: 1 },
          }),
          409,
          'LAST_OWNER',
        );

        const second = expectOk(
          await invite(t, owner, {
            name: 'Sunita Mehta',
            mobile: '9100000060',
            role: 'owner',
            plantIds: [],
          }),
          userSchema,
          201,
        );
        const demoted = expectOk(
          await call(t, 'PATCH', `/v1/users/${PEOPLE.rahul.id}`, {
            token: owner,
            body: { role: 'city_staff', version: 1 },
          }),
          userSchema,
        );
        expect(demoted).toMatchObject({ role: 'city_staff', plantIds: [] });

        // Sunita is now the only owner, and is protected in turn.
        const sunita = (await signUpAndJoin(t, { ...second, email: second.email! })).accessToken;
        expectError(
          await call(t, 'POST', `/v1/users/${second.id}/deactivate`, { token: sunita }),
          409,
          'LAST_OWNER',
        );
      });

      it('Review Focus 1: a deactivated second owner does not count — Rahul is still the last active owner', async () => {
        const t = target();
        const owner = await tokenFor(t, PEOPLE.rahul);
        const second = expectOk(
          await invite(t, owner, {
            name: 'Sunita Mehta',
            mobile: '9100000060',
            role: 'owner',
            plantIds: [],
          }),
          userSchema,
          201,
        );
        expectOk(
          await call(t, 'POST', `/v1/users/${second.id}/deactivate`, { token: owner }),
          userSchema,
        );
        expectError(
          await call(t, 'PATCH', `/v1/users/${PEOPLE.rahul.id}`, {
            token: owner,
            body: { role: 'city_staff', version: 1 },
          }),
          409,
          'LAST_OWNER',
        );
        expectError(
          await call(t, 'POST', `/v1/users/${PEOPLE.rahul.id}/deactivate`, { token: owner }),
          409,
          'LAST_OWNER',
        );
      });

      it('a role change applies to tokens already issued: demoted Rahul’s old token → 403 on admin routes', async () => {
        const t = target();
        const rahul = await tokenFor(t, PEOPLE.rahul);
        expectOk(
          await invite(t, rahul, {
            name: 'Sunita Mehta',
            mobile: '9100000060',
            role: 'owner',
            plantIds: [],
          }),
          userSchema,
          201,
        );
        expectOk(
          await call(t, 'PATCH', `/v1/users/${PEOPLE.rahul.id}`, {
            token: rahul,
            body: { role: 'city_staff', version: 1 },
          }),
          userSchema,
        );
        expectError(await call(t, 'GET', '/v1/users', { token: rahul }), 403, 'FORBIDDEN');
        const me = expectOk(await call(t, 'GET', '/v1/me', { token: rahul }), meSchema);
        expect(me.role).toBe('city_staff');
      });

      it('a plant change applies to tokens already issued: Rohit moved to Ashwood sees BRM, not ALP', async () => {
        const t = target();
        const rohit = await tokenFor(t, PEOPLE.rohit);
        const before = expectOk(
          await call(t, 'GET', '/v1/companies', { token: rohit }),
          z.array(companySchema),
        );
        expect(before.map((c) => c.code)).toEqual(['ALP']);
        const owner = await tokenFor(t, PEOPLE.rahul);
        expectOk(
          await call(t, 'PATCH', `/v1/users/${PEOPLE.rohit.id}`, {
            token: owner,
            body: { plantIds: [PLANT.ashwood], version: 1 },
          }),
          userSchema,
        );
        const list = expectOk(
          await call(t, 'GET', '/v1/companies', { token: rohit }),
          z.array(companySchema),
        );
        expect(list.map((c) => c.code)).toEqual(['BRM']);
        expectError(
          await call(t, 'GET', `/v1/plants/${PLANT.birchwood}`, { token: rohit }),
          404,
          'NOT_FOUND',
        );
      });

      it('Dinesh status invited; signing in alone keeps it invited; accepting → active', async () => {
        const t = target();
        const owner = await tokenFor(t, PEOPLE.rahul);
        expect((await userById(t, owner, PEOPLE.dinesh.id)).status).toBe('invited');
        const dinesh = await registerAndVerify(t, {
          name: 'Dinesh Nair',
          email: 'dinesh.nair@acme.example',
          mobile: PEOPLE.dinesh.mobile,
          password: 'steel-raipur-26',
        });
        expect((await userById(t, owner, PEOPLE.dinesh.id)).status).toBe('invited');
        expect(dinesh.session.invitations.map((i) => i.id)).toEqual([PEOPLE.dinesh.id]);
        await call(t, 'POST', `/v1/invitations/${PEOPLE.dinesh.id}/accept`, { token: dinesh.accessToken });
        expect((await userById(t, owner, PEOPLE.dinesh.id)).status).toBe('active');
      });

      it('deactivate → inactive and refresh revoked; reactivate → active and can sign in again', async () => {
        const t = target();
        const owner = await tokenFor(t, PEOPLE.rahul);
        const pooja = await signIn(t, PEOPLE.pooja.email);
        const off = expectOk(
          await call(t, 'POST', `/v1/users/${PEOPLE.pooja.id}/deactivate`, { token: owner }),
          userSchema,
        );
        expect(off).toMatchObject({ active: false, status: 'inactive' });
        expectError(
          await call(t, 'POST', '/v1/auth/refresh', {
            body: { refreshToken: pooja.refreshToken, deviceId: DEVICE_A },
          }),
          401,
          'UNAUTHENTICATED',
        );
        const on = expectOk(
          await call(t, 'POST', `/v1/users/${PEOPLE.pooja.id}/reactivate`, { token: owner }),
          userSchema,
        );
        expect(on).toMatchObject({ active: true, status: 'active' });
        expectOk(
          await call(t, 'GET', '/v1/me', {
            token: (await signIn(t, PEOPLE.pooja.email)).accessToken,
          }),
          meSchema,
        );
      });

      it('deactivate or reactivate an unknown or foreign user → 404', async () => {
        const t = target();
        const other = await t.fixtures.createTenant('Other Group');
        const owner = await tokenFor(t, PEOPLE.rahul);
        expectError(
          await call(t, 'POST', `/v1/users/${RANDOM_ID}/deactivate`, { token: owner }),
          404,
          'NOT_FOUND',
        );
        const theirOwner = expectOk(
          await call(t, 'GET', '/v1/me', {
            token: await tokenFor(t, { email: ownerEmailOf(other) }),
          }),
          meSchema,
        );
        expectError(
          await call(t, 'POST', `/v1/users/${theirOwner.id}/reactivate`, { token: owner }),
          404,
          'NOT_FOUND',
        );
      });
    });
  });
}

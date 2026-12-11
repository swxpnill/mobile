import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  INVITATION_TTL_MS,
  SAMPLE_WORLD,
  createTenantResponseSchema,
  meSchema,
  sessionSchema,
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
  PLANT,
  RANDOM_ID,
  SECOND,
  type ContractTarget,
  type TargetFactory,
  call,
  expectError,
  expectOk,
  newKey,
  personSignInByPhone,
  pickTenant,
  signIn,
  ownerEmailOf,
  tokenFor,
  useTarget,
} from '../harness.ts';

const users = z.array(userSchema);
const MEERA = '+919900000001';
const ASHA = '+919900000002';
const VIJAY = '+919900000003';

const createBusiness = (t: ContractTarget, token: string, tenantName: string, personName = 'Meera Kumar') =>
  call(t, 'POST', '/v1/tenants', { token, body: { personName, tenantName } });

const invite = (t: ContractTarget, owner: string, body: { name: string; mobile: string; role: string; plantIds: string[] }) =>
  call(t, 'POST', '/v1/users', { token: owner, idempotencyKey: newKey(), body });

const session = async (t: ContractTarget, token: string) =>
  expectOk(await call(t, 'GET', '/v1/session', { token }), sessionSchema);

const refresh = (t: ContractTarget, refreshToken: string, deviceId: string, tenantId?: string) =>
  call(t, 'POST', '/v1/auth/refresh', { body: { refreshToken, deviceId, ...(tenantId ? { tenantId } : {}) } });

async function statusOf(t: ContractTarget, owner: string, id: string) {
  const u = expectOk(await call(t, 'GET', '/v1/users', { token: owner }), users).find((x) => x.id === id);
  if (!u) throw new Error(`user ${id} not listed`);
  return u.status;
}

/** A person who owns business A (created) and is a supervisor in B (the fixture tenant). */
async function personInTwo(t: ContractTarget) {
  const b = await t.fixtures.createTenant('Bansal Metals');
  const bOwner = await tokenFor(t, { email: ownerEmailOf(b) });
  const meera = await personSignInByPhone(t, MEERA);
  const a = expectOk(await createBusiness(t, meera.accessToken, 'Kumar Steels'), createTenantResponseSchema, 201);
  const inv = expectOk(
    await invite(t, bOwner, { name: 'Meera Kumar', mobile: MEERA, role: 'supervisor', plantIds: [b.plantId] }),
    userSchema,
    201,
  );
  expectOk(await call(t, 'POST', `/v1/invitations/${inv.id}/accept`, { token: meera.accessToken }), tenantAccessSchema);
  return { a, b, bOwner, meera, bMembershipId: inv.id };
}

export function register(factory: TargetFactory): void {
  describe('contract: identity', () => {
    const target = useTarget(factory);

    it('new number signs in with no businesses', async () => {
      const t = target();
      const v = await personSignInByPhone(t, MEERA);
      expect(v.tenantId).toBeNull();
      expect(v.session).toEqual({ person: { id: v.session.person.id, mobile: MEERA, name: null }, tenants: [], invitations: [] });
      expectError(await call(t, 'GET', '/v1/home', { token: v.accessToken }), 401, 'UNAUTHENTICATED');
      expect(await session(t, v.accessToken)).toEqual(v.session);
    });

    it('create business makes the owner', async () => {
      const t = target();
      const v = await personSignInByPhone(t, MEERA);
      const created = expectOk(await createBusiness(t, v.accessToken, '  Kumar Steels '), createTenantResponseSchema, 201);
      expect(created.tenant.name).toBe('Kumar Steels');
      expect(created.tenantId).toBe(created.tenant.id);
      const me = expectOk(await call(t, 'GET', '/v1/me', { token: created.accessToken }), meSchema);
      expect(me).toMatchObject({ name: 'Meera Kumar', role: 'owner', tenant: { id: created.tenant.id, name: 'Kumar Steels' } });
      expect(expectOk(await call(t, 'GET', '/v1/companies', { token: created.accessToken }), z.array(z.unknown()))).toEqual([]);
      const s = await session(t, v.accessToken);
      expect(s.person.name).toBe('Meera Kumar');
      expect(s.tenants).toEqual([
        expect.objectContaining({ tenantId: created.tenant.id, tenantName: 'Kumar Steels', role: 'owner', plantIds: [] }),
      ]);
    });

    it('same person, same name within 10 min returns the same tenant', async () => {
      const t = target();
      const v = await personSignInByPhone(t, MEERA);
      const first = expectOk(await createBusiness(t, v.accessToken, 'Kumar Steels'), createTenantResponseSchema, 201);
      t.clock.advance(10 * MINUTE - SECOND);
      const again = expectOk(await createBusiness(t, v.accessToken, 'Kumar Steels'), createTenantResponseSchema, 200);
      expect(again.tenant.id).toBe(first.tenant.id);
      t.clock.advance(SECOND);
      const later = expectOk(await createBusiness(t, v.accessToken, 'Kumar Steels'), createTenantResponseSchema, 201);
      expect(later.tenant.id).not.toBe(first.tenant.id);
    });

    it('sixth business is TENANT_LIMIT', async () => {
      const t = target();
      const v = await personSignInByPhone(t, MEERA);
      for (const n of [1, 2, 3, 4, 5]) {
        expectOk(await createBusiness(t, v.accessToken, `Kumar Steels ${n}`), createTenantResponseSchema, 201);
      }
      expectError(await createBusiness(t, v.accessToken, 'Kumar Steels 6'), 422, 'TENANT_LIMIT');
      expect((await session(t, v.accessToken)).tenants).toHaveLength(5);
    });

    it('create business refuses names outside 2–60 characters', async () => {
      const t = target();
      const v = await personSignInByPhone(t, MEERA);
      expectError(await createBusiness(t, v.accessToken, 'J'), 422, 'VALIDATION');
      expectError(await createBusiness(t, v.accessToken, 'x'.repeat(61)), 422, 'VALIDATION');
    });

    it('invitation shows, accept joins', async () => {
      const t = target();
      const owner = await tokenFor(t, PEOPLE.rahul);
      const inv = expectOk(
        await invite(t, owner, { name: 'Asha Kumar', mobile: '9900000002', role: 'supervisor', plantIds: [PLANT.birchwood] }),
        userSchema,
        201,
      );
      const asha = await personSignInByPhone(t, ASHA);
      expect(asha.session.tenants).toEqual([]);
      const [i] = asha.session.invitations;
      expect(asha.session.invitations).toHaveLength(1);
      expect(i).toMatchObject({
        id: inv.id,
        tenantId: SAMPLE_WORLD.tenant.id,
        tenantName: 'Acme Group',
        role: 'supervisor',
        plantIds: [PLANT.birchwood],
        plantNames: ['Birchwood'],
        invitedByName: 'Rahul Mehta',
      });
      expect(Date.parse(i!.expiresAt) - Date.parse(i!.invitedAt)).toBe(INVITATION_TTL_MS);

      const access = expectOk(await call(t, 'POST', `/v1/invitations/${inv.id}/accept`, { token: asha.accessToken }), tenantAccessSchema);
      expect(access.tenantId).toBe(SAMPLE_WORLD.tenant.id);
      const me = expectOk(await call(t, 'GET', '/v1/me', { token: access.accessToken }), meSchema);
      expect(me).toMatchObject({ id: inv.id, name: 'Asha Kumar', role: 'supervisor', plantIds: [PLANT.birchwood] });
      expect(await statusOf(t, owner, inv.id)).toBe('active');
      const s = await session(t, asha.accessToken);
      expect(s.invitations).toEqual([]);
      expect(s.person.name).toBe('Asha Kumar');
      expect(s.tenants.map((m) => m.userId)).toEqual([inv.id]);
    });

    it('someone else cannot accept or decline an invitation', async () => {
      const t = target();
      const owner = await tokenFor(t, PEOPLE.rahul);
      const inv = expectOk(
        await invite(t, owner, { name: 'Asha Kumar', mobile: ASHA, role: 'city_staff', plantIds: [] }),
        userSchema,
        201,
      );
      const vijay = await personSignInByPhone(t, VIJAY);
      expectError(await call(t, 'POST', `/v1/invitations/${inv.id}/accept`, { token: vijay.accessToken }), 404, 'NOT_FOUND');
      expectError(await call(t, 'POST', `/v1/invitations/${inv.id}/decline`, { token: vijay.accessToken }), 404, 'NOT_FOUND');
      expect(await statusOf(t, owner, inv.id)).toBe('invited');
    });

    it('decline drops the invitation and can be re-invited', async () => {
      const t = target();
      const owner = await tokenFor(t, PEOPLE.rahul);
      const body = { name: 'Asha Kumar', mobile: ASHA, role: 'city_staff', plantIds: [] };
      const inv = expectOk(await invite(t, owner, body), userSchema, 201);
      const asha = await personSignInByPhone(t, ASHA);
      const out = await call(t, 'POST', `/v1/invitations/${inv.id}/decline`, { token: asha.accessToken });
      expect(out.status).toBe(204);
      expect((await session(t, asha.accessToken)).invitations).toEqual([]);
      expect(await statusOf(t, owner, inv.id)).toBe('declined');

      const again = expectOk(await invite(t, owner, body), userSchema, 200);
      expect(again).toMatchObject({ id: inv.id, status: 'invited' });
      expect((await session(t, asha.accessToken)).invitations.map((i) => i.id)).toEqual([inv.id]);
    });

    it('invitation expires after 7 days', async () => {
      const t = target();
      const owner = await tokenFor(t, PEOPLE.rahul);
      const inv = expectOk(
        await invite(t, owner, { name: 'Asha Kumar', mobile: ASHA, role: 'city_staff', plantIds: [] }),
        userSchema,
        201,
      );
      t.clock.advance(7 * DAY);
      const asha = await personSignInByPhone(t, ASHA);
      expect(asha.session.invitations).toEqual([]);
      expectError(
        await call(t, 'POST', `/v1/invitations/${inv.id}/accept`, { token: asha.accessToken }),
        422,
        'INVITATION_EXPIRED',
      );
      expect(await statusOf(t, await tokenFor(t, PEOPLE.rahul), inv.id)).toBe('expired');
    });

    it('tenant token of A never reads B', async () => {
      const t = target();
      const { a, b } = await personInTwo(t);
      for (const path of [`/v1/companies/${b.companyId}`, `/v1/plants/${b.plantId}`]) {
        expectError(await call(t, 'GET', path, { token: a.accessToken }), 404, 'NOT_FOUND');
      }
      expect(expectOk(await call(t, 'GET', '/v1/companies', { token: a.accessToken }), z.array(z.unknown()))).toEqual([]);
      const me = expectOk(await call(t, 'GET', '/v1/me', { token: a.accessToken }), meSchema);
      expect(me.tenant.id).toBe(a.tenant.id);
    });

    it('the session lists both businesses, most recently used first', async () => {
      const t = target();
      const { a, b, meera } = await personInTwo(t);
      t.clock.advance(MINUTE);
      await pickTenant(t, meera.accessToken, b.tenantId);
      expect((await session(t, meera.accessToken)).tenants.map((m) => m.tenantId)).toEqual([b.tenantId, a.tenant.id]);
      t.clock.advance(MINUTE);
      await pickTenant(t, meera.accessToken, a.tenant.id);
      expect((await session(t, meera.accessToken)).tenants.map((m) => m.tenantId)).toEqual([a.tenant.id, b.tenantId]);
    });

    it('session/tenant without membership is 404', async () => {
      const t = target();
      const v = await personSignInByPhone(t, MEERA);
      expectError(await call(t, 'POST', '/v1/session/tenant', { token: v.accessToken, body: { tenantId: RANDOM_ID } }), 404, 'NOT_FOUND');
      expectError(
        await call(t, 'POST', '/v1/session/tenant', { token: v.accessToken, body: { tenantId: SAMPLE_WORLD.tenant.id } }),
        404,
        'NOT_FOUND',
      );
    });

    it('refresh stays in the named tenant', async () => {
      const t = target();
      const { b, meera } = await personInTwo(t);
      const inB = expectOk(await refresh(t, meera.refreshToken, DEVICE_A, b.tenantId), tokenPairSchema);
      expect(inB.tenantId).toBe(b.tenantId);
      expect(expectOk(await call(t, 'GET', '/v1/me', { token: inB.accessToken }), meSchema).tenant.id).toBe(b.tenantId);
      const person = expectOk(await refresh(t, inB.refreshToken, DEVICE_A), tokenPairSchema);
      expect(person.tenantId).toBeNull();
      expectError(await call(t, 'GET', '/v1/me', { token: person.accessToken }), 401, 'UNAUTHENTICATED');
    });

    it('suspension in one business keeps the other', async () => {
      const t = target();
      const { a, b, bOwner, meera, bMembershipId } = await personInTwo(t);
      expectOk(await call(t, 'POST', `/v1/users/${bMembershipId}/deactivate`, { token: bOwner }), userSchema);
      const lost = expectOk(await refresh(t, meera.refreshToken, DEVICE_A, b.tenantId), tokenPairSchema);
      expect(lost.tenantId).toBeNull();
      const stays = expectOk(await refresh(t, lost.refreshToken, DEVICE_A, a.tenant.id), tokenPairSchema);
      expect(stays.tenantId).toBe(a.tenant.id);
      expect((await session(t, stays.accessToken)).tenants.map((m) => m.tenantId)).toEqual([a.tenant.id]);
    });

    it('suspension of the only membership signs the phone out', async () => {
      const t = target();
      const owner = await tokenFor(t, PEOPLE.rahul);
      const inv = expectOk(
        await invite(t, owner, { name: 'Asha Kumar', mobile: ASHA, role: 'city_staff', plantIds: [] }),
        userSchema,
        201,
      );
      const asha = await personSignInByPhone(t, ASHA);
      await call(t, 'POST', `/v1/invitations/${inv.id}/accept`, { token: asha.accessToken });
      expectOk(await call(t, 'POST', `/v1/users/${inv.id}/deactivate`, { token: owner }), userSchema);
      expectError(await refresh(t, asha.refreshToken, DEVICE_A, SAMPLE_WORLD.tenant.id), 401, 'UNAUTHENTICATED');
    });

    it('reuse after grace revokes only that device', async () => {
      const t = target();
      const phone = await signIn(t, PEOPLE.rahul.email, DEVICE_A);
      const tablet = await signIn(t, PEOPLE.rahul.email, DEVICE_B);
      const next = expectOk(await refresh(t, phone.refreshToken, DEVICE_A, SAMPLE_WORLD.tenant.id), tokenPairSchema);
      t.clock.advance(31 * SECOND);
      expectError(await refresh(t, phone.refreshToken, DEVICE_A, SAMPLE_WORLD.tenant.id), 401, 'UNAUTHENTICATED');
      expectError(await refresh(t, next.refreshToken, DEVICE_A, SAMPLE_WORLD.tenant.id), 401, 'UNAUTHENTICATED');
      expectOk(await refresh(t, tablet.refreshToken, DEVICE_B, SAMPLE_WORLD.tenant.id), tokenPairSchema);
    });

    it('leave: last owner refused, staff may leave', async () => {
      const t = target();
      const { a, b, meera } = await personInTwo(t);
      expectError(await call(t, 'POST', '/v1/me/leave', { token: a.accessToken }), 409, 'LAST_OWNER');
      const inB = await pickTenant(t, meera.accessToken, b.tenantId);
      const out = await call(t, 'POST', '/v1/me/leave', { token: inB.accessToken });
      expect(out.status).toBe(204);
      expect((await session(t, meera.accessToken)).tenants.map((m) => m.tenantId)).toEqual([a.tenant.id]);
      expectError(await call(t, 'POST', '/v1/session/tenant', { token: meera.accessToken, body: { tenantId: b.tenantId } }), 404, 'NOT_FOUND');
    });

    it('OTP send limits: five an hour per number, ten a day per phone', async () => {
      const t = target();
      const send = (mobile: string, deviceId?: string) =>
        call(t, 'POST', '/v1/auth/request-code', { body: { mobile, ...(deviceId ? { deviceId } : {}) } });
      for (let n = 0; n < 5; n += 1) {
        expect((await send(MEERA)).status).toBe(200);
        t.clock.advance(31 * SECOND);
      }
      expectError(await send(MEERA), 429, 'RATE_LIMITED');
      t.clock.advance(60 * MINUTE);
      expect((await send(MEERA)).status).toBe(200);

      for (let n = 10; n < 20; n += 1) expect((await send(`+9199000000${n}`, DEVICE_B)).status).toBe(200);
      expectError(await send('+919900000020', DEVICE_B), 429, 'RATE_LIMITED');
      expect((await send('+919900000020', DEVICE_A)).status).toBe(200);
    });
  });
}

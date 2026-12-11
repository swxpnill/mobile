import { describe, expect, it } from 'vitest';
import { MAX_READING_KG } from '../rules/trucks.ts';
import { weightKgSchema } from './trucks.ts';
import {
  companySchema,
  createCompanyBodySchema,
  createPlantBodySchema,
  gstinSchema,
  inviteUserBodySchema,
  meSchema,
  plantSchema,
  refreshBodySchema,
  registerBodySchema,
  tokenPairSchema,
  updateCompanyBodySchema,
  updatePlantBodySchema,
  updateMeBodySchema,
  updatePreferencesBodySchema,
  updateUserBodySchema,
  userSchema,
  verifyEmailBodySchema,
  createTenantBodySchema,
  sessionSchema,
  verifyResponseSchema,
} from '../index.ts';

const id = '3f2b8c1e-5d4a-4e7b-9a10-2c6d8e9f0a1b';
const id2 = '7a1c9d2e-8b3f-4c5d-a6e7-1f2a3b4c5d6e';

describe('auth schemas', () => {
  it('verify-email', () => {
    const ok = verifyEmailBodySchema.parse({ email: ' Rahul@Acme.example ', code: '123456', deviceId: id });
    expect(ok.email).toBe('rahul@acme.example');
    expect(verifyEmailBodySchema.safeParse({ email: 'rahul@acme.example', code: '12345', deviceId: id }).success).toBe(false);
    expect(verifyEmailBodySchema.safeParse({ email: 'rahul@acme.example', code: '123456', deviceId: 'x' }).success).toBe(false);
    // The business is chosen after sign-in (POST /v1/session/tenant), never at verify.
    expect(verifyEmailBodySchema.parse({ email: 'rahul@acme.example', code: '123456', deviceId: id, tenantId: id2 })).not.toHaveProperty(
      'tenantId',
    );
  });
  it('token pair names its tenant, or null for a person token', () => {
    const pair = { accessToken: 'a', refreshToken: 'r', accessExpiresAt: '2026-11-04T10:00:00.000Z', tenantId: null };
    expect(tokenPairSchema.safeParse(pair).success).toBe(true);
    expect(tokenPairSchema.safeParse({ ...pair, tenantId: id }).success).toBe(true);
    expect(tokenPairSchema.safeParse({ ...pair, tenantId: undefined }).success).toBe(false);
    expect(tokenPairSchema.safeParse({ ...pair, accessExpiresAt: 'tomorrow' }).success).toBe(false);
  });
  it('refresh may name a tenant', () => {
    expect(refreshBodySchema.safeParse({ refreshToken: 'r', deviceId: id }).success).toBe(true);
    expect(refreshBodySchema.safeParse({ refreshToken: 'r', deviceId: id, tenantId: id2 }).success).toBe(true);
    expect(refreshBodySchema.safeParse({ refreshToken: 'r' }).success).toBe(false);
  });
});

describe('session schemas', () => {
  it('create business trims names and holds them to 2–60 characters', () => {
    expect(createTenantBodySchema.parse({ personName: '  Meera Kumar ', tenantName: 'Kumar Steels' })).toEqual({
      personName: 'Meera Kumar',
      tenantName: 'Kumar Steels',
    });
    expect(createTenantBodySchema.safeParse({ personName: 'M', tenantName: 'Kumar Steels' }).success).toBe(false);
    expect(createTenantBodySchema.safeParse({ personName: 'Meera', tenantName: 'x'.repeat(61) }).success).toBe(false);
    expect(createTenantBodySchema.safeParse({ personName: 'Meera', tenantName: 'x'.repeat(60) }).success).toBe(true);
  });
  it('a session lists the person, their businesses and invitations', () => {
    const session = {
      person: { id, mobile: '+919826012345', email: 'meera@kumarsteels.example', name: null },
      tenants: [{ tenantId: id2, tenantName: 'Acme Group', userId: id, role: 'owner', plantIds: [], lastUsedAt: null }],
      invitations: [],
    };
    expect(sessionSchema.parse(session)).toEqual(session);
    expect(
      verifyResponseSchema.safeParse({ accessToken: 'a', refreshToken: 'r', accessExpiresAt: '2026-11-04T10:00:00.000Z', tenantId: null, session })
        .success,
    ).toBe(true);
  });
});

describe('me schemas', () => {
  const me = {
    id,
    name: 'Alpha',
    mobile: '+919826012345',
    email: 'alpha@acme.example',
    designation: null,
    joinedAt: null,
    role: 'owner',
    plantIds: [],
    preferences: { unitBasis: 'mt' },
    tenant: { id: id2, name: 'Alpha Steels' },
  };
  it('parses me', () => {
    expect(meSchema.safeParse(me).success).toBe(true);
    expect(meSchema.safeParse({ ...me, role: 'admin' }).success).toBe(false);
    expect(meSchema.safeParse({ ...me, mobile: '9826012345' }).success).toBe(false);
  });
  it('me needs an email and holds designation and joinedAt', () => {
    const noEmail: Record<string, unknown> = { ...me };
    delete noEmail.email;
    expect(meSchema.safeParse(noEmail).success).toBe(false);
    expect(meSchema.safeParse({ ...me, designation: 'Director', joinedAt: '2026-11-04T10:00:00.000Z' }).success).toBe(true);
  });
  it('update preferences', () => {
    expect(updatePreferencesBodySchema.safeParse({ unitBasis: 'kg' }).success).toBe(true);
    expect(updatePreferencesBodySchema.safeParse({ unitBasis: 'ton' }).success).toBe(false);
  });
});

describe('updateMeBodySchema', () => {
  it('trims the name and holds it to 2-60 characters', () => {
    expect(updateMeBodySchema.parse({ name: '  Rahul Mehta  ' })).toEqual({ name: 'Rahul Mehta' });
    expect(updateMeBodySchema.safeParse({ name: 'R' }).success).toBe(false);
    expect(updateMeBodySchema.safeParse({ name: '   ' }).success).toBe(false);
  });
  it('normalises the mobile', () => {
    expect(updateMeBodySchema.parse({ mobile: '098261 00012' })).toEqual({ mobile: '+919826100012' });
    expect(updateMeBodySchema.safeParse({ mobile: '12345' }).success).toBe(false);
  });
  it('designation: empty clears, trims, at most 60', () => {
    expect(updateMeBodySchema.parse({ designation: '' })).toEqual({ designation: null });
    expect(updateMeBodySchema.parse({ designation: '  Director ' })).toEqual({ designation: 'Director' });
    expect(updateMeBodySchema.safeParse({ designation: 'x'.repeat(61) }).success).toBe(false);
    expect(updateMeBodySchema.safeParse({ designation: 'x'.repeat(60) }).success).toBe(true);
  });
  it('needs at least one key and refuses others', () => {
    expect(updateMeBodySchema.safeParse({}).success).toBe(false);
    expect(updateMeBodySchema.safeParse({ email: 'x@y.example' }).success).toBe(false);
    expect(updateMeBodySchema.safeParse({ name: 'Rahul', email: 'x@y.example' }).success).toBe(false);
  });
});

describe('org schemas', () => {
  it('gstin', () => {
    expect(gstinSchema.safeParse('22AAACA1001A1ZQ').success).toBe(true);
    expect(gstinSchema.safeParse('22AAACA1001A1Z').success).toBe(false);
  });
  const company = { id, code: 'AAR', name: 'Alpha', gstin: null, orderPrefix: 'SO', colorSlot: null, active: true, version: 1 };
  it('company', () => {
    expect(companySchema.safeParse(company).success).toBe(true);
    expect(companySchema.safeParse({ ...company, code: 'aar' }).success).toBe(false);
    expect(companySchema.safeParse({ ...company, version: 0 }).success).toBe(false);
  });
  it('create/update company', () => {
    const body = { code: 'AAR', name: ' Alpha ', gstin: '22AAACA1001A1ZQ', orderPrefix: 'SO' };
    expect(createCompanyBodySchema.parse(body).name).toBe('Alpha');
    expect(createCompanyBodySchema.safeParse({ ...body, name: '  ' }).success).toBe(false);
    expect(updateCompanyBodySchema.safeParse({ name: 'X' }).success).toBe(false);
    expect(updateCompanyBodySchema.safeParse({ name: 'X', version: 2, active: false }).success).toBe(true);
  });
  it('company colour slot: optional on create, 0–3 or null', () => {
    const body = { code: 'AAR', name: 'Alpha', gstin: null, orderPrefix: 'SO' };
    expect(createCompanyBodySchema.safeParse(body).success).toBe(true);
    for (const colorSlot of [null, 0, 3]) {
      expect(createCompanyBodySchema.safeParse({ ...body, colorSlot }).success).toBe(true);
      expect(updateCompanyBodySchema.safeParse({ colorSlot, version: 1 }).success).toBe(true);
      expect(companySchema.safeParse({ ...company, colorSlot }).success).toBe(true);
    }
    for (const colorSlot of [4, -1, 1.5, '2']) {
      expect(createCompanyBodySchema.safeParse({ ...body, colorSlot }).success).toBe(false);
      expect(updateCompanyBodySchema.safeParse({ colorSlot, version: 1 }).success).toBe(false);
    }
    const without: Partial<typeof company> = { ...company };
    delete without.colorSlot;
    expect(companySchema.safeParse(without).success).toBe(false);
  });
  const plant = { id, companyId: id2, name: 'Raipur', location: 'Birchwood', active: true, version: 3 };
  it('plant', () => {
    expect(plantSchema.safeParse(plant).success).toBe(true);
    expect(plantSchema.safeParse({ ...plant, companyId: 'x' }).success).toBe(false);
    expect(createPlantBodySchema.safeParse({ companyId: id2, name: 'R', location: 'S' }).success).toBe(true);
    expect(createPlantBodySchema.safeParse({ companyId: id2, name: '', location: 'S' }).success).toBe(false);
    expect(updatePlantBodySchema.safeParse({ location: 'Z', version: 1 }).success).toBe(true);
    expect(updatePlantBodySchema.safeParse({ location: 'Z' }).success).toBe(false);
  });
});

describe('user schemas', () => {
  const user = {
    id, name: 'Dinesh', mobile: '+919876543210', role: 'supervisor', plantIds: [id2],
    active: true, status: 'invited', version: 1,
  };
  it('user', () => {
    expect(userSchema.safeParse(user).success).toBe(true);
    expect(userSchema.safeParse({ ...user, status: 'gone' }).success).toBe(false);
  });
  it('invite normalises mobile and needs an email', () => {
    const body = { name: 'Dinesh Nair', email: ' Dinesh@Acme.example ', mobile: '9876543210', role: 'supervisor', plantIds: [id] };
    expect(inviteUserBodySchema.parse(body)).toMatchObject({ mobile: '+919876543210', email: 'dinesh@acme.example' });
    expect(inviteUserBodySchema.safeParse({ ...body, email: undefined }).success).toBe(false);
    expect(
      inviteUserBodySchema.safeParse({ name: 'D', mobile: '12', role: 'supervisor', plantIds: [id] }).success,
    ).toBe(false);
  });
  it('update user', () => {
    expect(updateUserBodySchema.safeParse({ role: 'plant_head', version: 2 }).success).toBe(true);
    expect(updateUserBodySchema.safeParse({ role: 'plant_head' }).success).toBe(false);
  });
});

describe('weighbridge reading limit', () => {
  it('MAX_READING_KG is the most weightKgSchema takes', () => {
    expect(MAX_READING_KG).toBe(100_000);
    expect(weightKgSchema.safeParse(MAX_READING_KG).success).toBe(true);
    expect(weightKgSchema.safeParse(MAX_READING_KG + 1).success).toBe(false);
  });
  it('registerBodySchema normalises email and mobile and keeps the password as typed', () => {
    const b = registerBodySchema.parse({
      name: 'Rajesh', email: ' R@X.IN ', mobile: '98261 00012', password: 'steel-raipur-26', deviceId: id,
    });
    expect(b.email).toBe('r@x.in');
    expect(b.mobile).toBe('+919826100012');
  });

  it('inviteUserBodySchema normalises an optional email', () => {
    const b = inviteUserBodySchema.parse({
      name: 'New', email: ' New@X.Example ', mobile: '9876543210', role: 'supervisor', plantIds: [id],
    });
    expect(b.email).toBe('new@x.example');
  });
});

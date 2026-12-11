import { DEFAULT_TENANT_SETTINGS, DEV_PASSWORD, SAMPLE_MASTERS, SAMPLE_WORLD, TRIAL_MS } from '@tonnage/shared';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { v7 as uuidv7 } from 'uuid';
import { createPasswordHasher } from '../auth/password.ts';
import type { Clock } from '../clock.ts';
import type { Db, Tx } from './client.ts';
import { pgError } from './pg-error.ts';
import {
  companies,
  contactNumbers,
  parties,
  partyAddresses,
  partyContacts,
  people,
  plants,
  productCompanies,
  products,
  tenants,
  userPlants,
  users,
} from './schema/index.ts';

/**
 * Inserts the org layer of `SAMPLE_WORLD` (tenant, companies, plants, users, user plants) and the
 * masters of `SAMPLE_MASTERS` (parties with contacts and addresses, products with their companies)
 * with the fixtures' ids, mirroring the mock's `seedState`. Needs the owner connection (RLS would
 * refuse the runtime role). One transaction; each layer is skipped when it is already there.
 * Demo orders are not seeded (plan Ruling 10).
 */
export async function seed(ownerDb: Db, clock: Clock): Promise<{ tenantId: string }> {
  // The sample people all share a published password (DEV_PASSWORD): never in a production database.
  if (process.env.NODE_ENV === 'production') throw new Error('seed: refusing to run with NODE_ENV=production');
  const tenantId = SAMPLE_WORLD.tenant.id;
  const now = new Date(clock.now());
  // One Argon2id hash of DEV_PASSWORD, reused for every sample person (salted once; they are sample data).
  const devHash = await createPasswordHasher().hash(DEV_PASSWORD);

  await ownerDb.transaction(async (tx) => {
    const tenant = await tx.select({ id: tenants.id }).from(tenants).where(eq(tenants.id, tenantId));
    if (tenant.length === 0) await seedOrg(tx, tenantId, now);
    // Every run, so a database seeded before TON-65 gains the emails and passwords (idempotent updates).
    await seedCredentials(tx, now, devHash);
    // Checked on its own, so a database seeded before B2 (org layer only) gains the masters.
    const firstParty = SAMPLE_MASTERS.parties[0]?.id ?? '';
    const masters = await tx.select({ id: parties.id }).from(parties).where(eq(parties.id, firstParty));
    if (masters.length === 0) {
      try {
        await seedMasters(tx, tenantId, now);
      } catch (e) {
        throw mastersClash(e) ?? e;
      }
    }
  });
  return { tenantId };
}

/**
 * A unique violation while adding the masters means the database already holds a record the
 * sample one collides with (a party with a sample GSTIN, a product with a sample name): say which,
 * and how to get past it, instead of a raw driver error.
 */
function mastersClash(e: unknown): Error | null {
  const pg = pgError(e);
  if (pg?.code !== '23505') return null;
  return new Error(
    `seed: a sample master clashes with a record already in this database ` +
      `(${pg.constraint ?? 'unique index'}: ${pg.detail ?? 'duplicate key'}). ` +
      'Rename or delete that record, or start from an empty dev database ' +
      '(stop `pnpm dev:db`, delete apps/api/.pgdata, then run db:migrate and db:seed again).',
    { cause: e },
  );
}

/**
 * Sample people sign in by email: set each one's email (verified), password hash and the membership
 * email, matching rows by their (proven) mobile. Re-running rewrites the same values.
 */
async function seedCredentials(tx: Tx, now: Date, hash: string): Promise<void> {
  for (const u of SAMPLE_WORLD.users) {
    await tx
      .update(people)
      .set({ email: u.email, emailVerifiedAt: now, passwordHash: hash, passwordChangedAt: now, updatedAt: now })
      .where(and(eq(people.mobile, u.mobile), eq(people.mobileUnproven, false)));
    // The seeded invitation is phone-era (no email), so it still matches by mobile, as in the mock.
    if (u.status !== 'invited') await tx.update(users).set({ email: u.email }).where(eq(users.id, u.id));
  }
}

/** The org layer: tenant, companies, plants, users and their plants. */
async function seedOrg(tx: Tx, tenantId: string, now: Date): Promise<void> {
  const w = SAMPLE_WORLD;
  const stamps = { createdAt: now, updatedAt: now };
  await tx.insert(tenants).values({
    id: tenantId,
    name: w.tenant.name,
    settings: { ...DEFAULT_TENANT_SETTINGS },
    plan: 'trial',
    trialEndsAt: new Date(now.getTime() + TRIAL_MS),
    ...stamps,
  });
  await tx.insert(companies).values(
    w.companies.map((c) => ({
      id: c.id,
      tenantId,
      code: c.code,
      name: c.name,
      gstin: c.gstin,
      orderPrefix: c.orderPrefix,
      active: true,
      version: 1,
      ...stamps,
    })),
  );
  await tx.insert(plants).values(
    w.plants.map((p) => ({
      id: p.id,
      tenantId,
      companyId: p.companyId,
      name: p.name,
      location: p.location,
      active: true,
      version: 1,
      ...stamps,
    })),
  );
  // One person per joined number (TON-62); Dinesh's invitation stays unlinked until he accepts.
  const joined = w.users.filter((u) => u.status !== 'invited');
  await tx
    .insert(people)
    .values(joined.map((u) => ({ id: uuidv7(), mobile: u.mobile, name: u.name, ...stamps })))
    .onConflictDoNothing({ target: people.mobile, where: sql`not mobile_unproven` });
  const personRows = await tx
    .select({ id: people.id, mobile: people.mobile })
    .from(people)
    .where(inArray(people.mobile, joined.map((u) => u.mobile)));
  const personOf = new Map(personRows.map((p) => [p.mobile, p.id]));
  await tx.insert(users).values(
    w.users.map((u) => ({
      id: u.id,
      tenantId,
      name: u.name,
      mobile: u.mobile,
      role: u.role,
      active: true,
      version: 1,
      preferences: { unitBasis: 'mt' as const },
      invitedAt: now,
      lastSeenAt: u.status === 'invited' ? null : now,
      personId: u.status === 'invited' ? null : (personOf.get(u.mobile) ?? null),
      joinedAt: u.status === 'invited' ? null : now,
      ...stamps,
    })),
  );
  const links = w.users.flatMap((u) =>
    u.plantIds.map((plantId) => ({ tenantId, userId: u.id, plantId, ...stamps })),
  );
  if (links.length > 0) await tx.insert(userPlants).values(links);
}

/** `SAMPLE_MASTERS`, as the mock's `seedMasters`: created by the owner, children in fixture order. */
async function seedMasters(tx: Tx, tenantId: string, now: Date): Promise<void> {
  const stamps = { createdAt: now, updatedAt: now };
  const createdBy = SAMPLE_WORLD.ids.users.rahul;
  const companyIdByCode = new Map(SAMPLE_WORLD.companies.map((c) => [c.code, c.id]));

  await tx.insert(parties).values(
    SAMPLE_MASTERS.parties.map((p) => ({
      id: p.id,
      tenantId,
      type: p.type,
      name: p.name,
      gstin: p.gstin,
      city: p.city,
      defaultCommissionPerMt: p.defaultCommissionPerMt,
      paymentTermsText: p.paymentTermsText,
      isSelfTransporter: p.isSelfTransporter,
      active: true,
      version: 1,
      createdBy,
      ...stamps,
    })),
  );
  const contacts = SAMPLE_MASTERS.parties.flatMap((p) =>
    p.contacts.map((c, position) => ({ party: p, contact: c, position })),
  );
  if (contacts.length > 0) {
    await tx.insert(partyContacts).values(
      contacts.map(({ party, contact, position }) => ({
        id: contact.id,
        tenantId,
        partyId: party.id,
        position,
        name: contact.name,
        roleLabel: contact.roleLabel,
        ...stamps,
      })),
    );
  }
  const numbers = contacts.flatMap(({ party, contact }) =>
    contact.numbers.map((n, position) => ({
      id: n.id,
      tenantId,
      partyId: party.id,
      contactId: contact.id,
      position,
      number: n.number,
      label: n.label,
      whatsapp: n.whatsapp,
      ...stamps,
    })),
  );
  if (numbers.length > 0) await tx.insert(contactNumbers).values(numbers);
  const addresses = SAMPLE_MASTERS.parties.flatMap((p) =>
    p.addresses.map((a, position) => ({
      id: a.id,
      tenantId,
      partyId: p.id,
      position,
      kind: a.kind,
      label: a.label,
      address: a.address,
      isDefault: a.isDefault,
      ...stamps,
    })),
  );
  if (addresses.length > 0) await tx.insert(partyAddresses).values(addresses);

  await tx.insert(products).values(
    SAMPLE_MASTERS.products.map((p) => ({
      id: p.id,
      tenantId,
      category: p.category,
      grade: p.grade,
      sizeLabel: p.sizeLabel,
      conversionPerMt: p.conversionPerMt,
      standardLengths: p.standardLengths.map((l) => ({ ...l })),
      active: true,
      version: 1,
      createdBy,
      ...stamps,
    })),
  );
  const links = SAMPLE_MASTERS.products.flatMap((p) =>
    p.companyCodes.map((code, position) => {
      const companyId = companyIdByCode.get(code);
      if (companyId === undefined) throw new Error(`seed: unknown company code ${code} on product ${p.id}`);
      return { tenantId, productId: p.id, companyId, position, ...stamps };
    }),
  );
  if (links.length > 0) await tx.insert(productCompanies).values(links);
}

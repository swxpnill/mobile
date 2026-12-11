import { createFakeClock } from '@tonnage/mock-api';
import type { PartyType, Role } from '@tonnage/shared';
import type { FastifyInstance } from 'fastify';
import type { DestinationStream } from 'pino';
import { v7 as uuidv7 } from 'uuid';
import { eq, sql } from 'drizzle-orm';
import { inject } from 'vitest';
import type { Clock } from '../src/clock.ts';
import { createDb, type Db } from '../src/db/client.ts';
import { companies, parties, partyAddresses, people, productCompanies, products, tenants, users } from '../src/db/schema/index.ts';
import { createTokens } from '../src/auth/tokens.ts';
import { loadEnv, type Env } from '../src/env.ts';
import type { OtpProvider } from '../src/auth/otp-provider.ts';
import { buildApp } from '../src/server.ts';
import type { EmailSender } from '../src/services/email/sender.ts';

/** 2026-11-03T04:30:00Z, the instant the contract examples use. */
export const TEST_NOW = Date.parse('2026-11-03T04:30:00.000Z');

export function testEnv(overrides: NodeJS.ProcessEnv = {}): Env {
  return loadEnv({
    NODE_ENV: 'test',
    DATABASE_URL: inject('appDatabaseUrl'),
    MIGRATION_DATABASE_URL: inject('ownerDatabaseUrl'),
    JWT_SECRET: 'test-secret-test-secret-test-secret-0123',
    RATE_LIMIT: 'off',
    LOG_LEVEL: 'silent',
    ...overrides,
  });
}

export interface TestApp {
  app: FastifyInstance;
  /** The runtime connection (role `tonnage_app`). */
  db: Db;
  /** Owner connection, for set-up and assertions that bypass RLS. */
  ownerDb: Db;
  clock: Clock;
  /** Empties every table (owner connection, restart identity, cascade). */
  reset(): Promise<void>;
  /** Closes the app and both pools. */
  close(): Promise<void>;
}

const open: TestApp[] = [];

export async function buildTestApp(
  opts: {
    clock?: Clock;
    env?: NodeJS.ProcessEnv;
    otp?: OtpProvider;
    logStream?: DestinationStream;
    email?: EmailSender;
  } = {},
): Promise<TestApp> {
  const clock = opts.clock ?? createFakeClock(TEST_NOW);
  const runtime = createDb(inject('appDatabaseUrl'));
  const owner = createDb(inject('ownerDatabaseUrl'));
  const app = await buildApp({
    env: testEnv(opts.env),
    db: runtime.db,
    clock,
    ...(opts.otp ? { otp: opts.otp } : {}),
    ...(opts.logStream ? { logStream: opts.logStream } : {}),
    ...(opts.email ? { email: opts.email } : {}),
  });
  const testApp: TestApp = {
    app,
    db: runtime.db,
    ownerDb: owner.db,
    clock,
    async reset() {
      // Drizzle's migration bookkeeping lives in schema `drizzle`, so it is never truncated here.
      const tables = await owner.db.$client.query<{ tablename: string }>(
        `select tablename from pg_tables where schemaname = 'public'`,
      );
      if (tables.rows.length === 0) return;
      const list = tables.rows.map((r) => `"public"."${r.tablename}"`).join(', ');
      await owner.db.$client.query(`truncate ${list} restart identity cascade`);
    },
    async close() {
      await app.close();
      await runtime.close();
      await owner.close();
    },
  };
  open.push(testApp);
  return testApp;
}

/** Closes every app and pool a test opened. Call from `afterEach`/`afterAll`. */
export async function closeTestApps(): Promise<void> {
  for (const t of open.splice(0)) await t.close();
}

const seededAt = new Date(TEST_NOW);
const stamps = { createdAt: seededAt, updatedAt: seededAt };

/** Inserts a tenant through the owner connection (bypassing RLS); returns its id. */
export async function ownerInsertTenant(ownerDb: Db, name: string): Promise<string> {
  const id = uuidv7();
  await ownerDb.insert(tenants).values({ id, name, settings: {}, ...stamps });
  return id;
}

/** Inserts a company through the owner connection; returns its id. */
export async function ownerInsertCompany(
  ownerDb: Db,
  tenantId: string,
  code: string,
): Promise<string> {
  const id = uuidv7();
  await ownerDb
    .insert(companies)
    .values({ id, tenantId, code, name: `${code} Ltd`, orderPrefix: code, ...stamps });
  return id;
}

/** Inserts a user through the owner connection; returns its id. */
export async function ownerInsertUser(
  ownerDb: Db,
  tenantId: string,
  user: { mobile: string; name: string; role?: Role; active?: boolean; invited?: boolean },
): Promise<string> {
  const id = uuidv7();
  // A joined member belongs to the number's person (TON-62); `invited: true` leaves a pending invitation.
  const personId = user.invited ? null : await ownerEnsurePerson(ownerDb, user.mobile, user.name);
  await ownerDb.insert(users).values({
    id,
    tenantId,
    name: user.name,
    mobile: user.mobile,
    role: user.role ?? 'owner',
    active: user.active ?? true,
    invitedAt: seededAt,
    personId,
    joinedAt: personId ? seededAt : null,
    ...stamps,
  });
  return id;
}

/** The person for a number (created on first use), through the owner connection. */
export async function ownerEnsurePerson(ownerDb: Db, mobile: string, name: string | null): Promise<string> {
  await ownerDb
    .insert(people)
    .values({ id: uuidv7(), mobile, name, ...stamps })
    .onConflictDoNothing({ target: people.mobile, where: sql`not mobile_unproven` });
  const [row] = await ownerDb.select({ id: people.id }).from(people).where(eq(people.mobile, mobile));
  if (!row) throw new Error(`no person for ${mobile}`);
  return row.id;
}

/**
 * Inserts a party through the owner connection (R3: tests make their own masters). A customer also
 * gets a default bill-to and a default ship-to site, whose ids are returned.
 */
export async function ownerInsertParty(
  ownerDb: Db,
  tenantId: string,
  createdBy: string,
  party: { type: PartyType; name: string; gstin?: string | null; active?: boolean; defaultCommissionPerMt?: number | null },
): Promise<{ id: string; billToId: string | null; shipToId: string | null }> {
  const id = uuidv7();
  await ownerDb.insert(parties).values({
    id,
    tenantId,
    type: party.type,
    name: party.name,
    gstin: party.gstin ?? null,
    city: 'Raipur',
    defaultCommissionPerMt: party.defaultCommissionPerMt ?? (party.type === 'broker' ? 150 : null),
    paymentTermsText: '',
    isSelfTransporter: false,
    active: party.active ?? true,
    createdBy,
    ...stamps,
  });
  if (party.type !== 'customer') return { id, billToId: null, shipToId: null };
  const billToId = uuidv7();
  const shipToId = uuidv7();
  await ownerDb.insert(partyAddresses).values([
    { id: billToId, tenantId, partyId: id, position: 0, kind: 'bill_to', label: 'Bill to', address: 'Raipur', isDefault: true, ...stamps },
    { id: shipToId, tenantId, partyId: id, position: 1, kind: 'ship_to', label: 'Site', address: 'Birchwood', isDefault: true, ...stamps },
  ]);
  return { id, billToId, shipToId };
}

/** Inserts a product linked to the given companies (in that order) through the owner connection; returns its id. */
export async function ownerInsertProduct(
  ownerDb: Db,
  tenantId: string,
  createdBy: string,
  companyIds: string[],
  product: { category?: string; grade?: string; sizeLabel?: string; conversionPerMt?: number } = {},
): Promise<string> {
  const id = uuidv7();
  await ownerDb.insert(products).values({
    id,
    tenantId,
    category: product.category ?? 'TMT',
    grade: product.grade ?? 'Fe500D',
    sizeLabel: product.sizeLabel ?? '12 mm',
    conversionPerMt: product.conversionPerMt ?? 0,
    standardLengths: [],
    createdBy,
    ...stamps,
  });
  await ownerDb
    .insert(productCompanies)
    .values(companyIds.map((companyId, position) => ({ tenantId, productId: id, companyId, position, ...stamps })));
  return id;
}

/** An `Authorization` header for a user, signed with the test secret at the test clock's time. */
export async function bearerFor(
  t: TestApp,
  tenantId: string,
  userId: string,
): Promise<Record<string, string>> {
  const [row] = await t.ownerDb.select({ personId: users.personId }).from(users).where(eq(users.id, userId));
  if (!row?.personId) throw new Error(`bearerFor: ${userId} has not joined`);
  const { token } = await createTokens(testEnv().JWT_SECRET).issueTenantAccess(
    { id: userId, tenantId, personId: row.personId },
    uuidv7(),
    t.clock.now(),
  );
  return { authorization: `Bearer ${token}` };
}

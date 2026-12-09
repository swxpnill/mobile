import type { ContractFixtures } from '@tonnage/contract-tests';
import { DEFAULT_TENANT_SETTINGS, DEV_PASSWORD } from '@tonnage/shared';
import { eq, like, sql } from 'drizzle-orm';
import { v7 as uuidv7 } from 'uuid';
import { createPasswordHasher } from '../src/auth/password.ts';
import type { Clock } from '../src/clock.ts';
import type { Db } from '../src/db/client.ts';
import { companies, people, plants, tenants, users } from '../src/db/schema/index.ts';
import { ownerInsertTruck } from './support/trucks.ts';

/**
 * The contract's test-only hooks against Postgres (owner connection, bypassing RLS), mirroring the
 * mock's `fixtures.ts`: a second tenant with an owner who never signed in, company `TNT`, one plant.
 */
export function apiFixtures(ownerDb: Db, clock: Clock): ContractFixtures {
  // One Argon2id hash of DEV_PASSWORD for every fixture owner (hashed once, on first use).
  let devHash: Promise<string> | undefined;
  return {
    async createTenant(name) {
      const at = new Date(clock.now());
      const stamps = { createdAt: at, updatedAt: at };
      const tenantId = uuidv7();
      const companyId = uuidv7();
      const plantId = uuidv7();
      const passwordHash = await (devHash ??= createPasswordHasher().hash(DEV_PASSWORD));
      return ownerDb.transaction(async (tx) => {
        // The mock's numbering: +917 and the tenant count, skipping numbers already taken.
        let n = (await tx.select({ id: tenants.id }).from(tenants)).length;
        let ownerMobile = '';
        for (;;) {
          ownerMobile = `+917${String(n).padStart(9, '0')}`;
          n += 1;
          const taken = await tx
            .select({ id: users.id })
            .from(users)
            .where(eq(users.mobile, ownerMobile));
          if (taken.length === 0) break;
        }
        // `owner-<k>@tenant.example`, as the mock: k = owners made so far + 1, skipping emails taken.
        const made = await tx.select({ email: people.email }).from(people).where(like(people.email, '%@tenant.example'));
        const taken = new Set(made.map((p) => p.email));
        let k = made.length + 1;
        while (taken.has(`owner-${k}@tenant.example`)) k += 1;
        const ownerEmail = `owner-${k}@tenant.example`;
        await tx
          .insert(tenants)
          .values({ id: tenantId, name, settings: { ...DEFAULT_TENANT_SETTINGS }, ...stamps });
        await tx.insert(companies).values({
          id: companyId,
          tenantId,
          code: 'TNT',
          name: `${name} Steels`,
          gstin: null,
          orderPrefix: 'SO-TNT',
          active: true,
          version: 1,
          ...stamps,
        });
        await tx.insert(plants).values({
          id: plantId,
          tenantId,
          companyId,
          name: 'Main',
          location: 'Raipur',
          active: true,
          version: 1,
          ...stamps,
        });
        // The owner has joined (a person with a verified email and DEV_PASSWORD), as the mock's fixture does; never signed in.
        await tx
          .insert(people)
          .values({
            id: uuidv7(),
            mobile: ownerMobile,
            name: `${name} Owner`,
            email: ownerEmail,
            emailVerifiedAt: at,
            passwordHash,
            passwordChangedAt: at,
            ...stamps,
          })
          .onConflictDoNothing({ target: people.mobile, where: sql`not mobile_unproven` });
        const [person] = await tx.select({ id: people.id }).from(people).where(eq(people.mobile, ownerMobile));
        await tx.insert(users).values({
          id: uuidv7(),
          tenantId,
          personId: person?.id ?? null,
          joinedAt: at,
          name: `${name} Owner`,
          mobile: ownerMobile,
          email: ownerEmail,
          role: 'owner',
          active: true,
          preferences: { unitBasis: 'mt' },
          invitedAt: at,
          lastSeenAt: null,
          version: 1,
          ...stamps,
        });
        return { tenantId, ownerMobile, ownerEmail, companyId, plantId };
      });
    },
    // Plan Ruling 9: plain inserts (trucks, plan lines, allocations), no weighments.
    async addTruck(input) {
      return { truckId: await ownerInsertTruck(ownerDb, input, clock.now()) };
    },
  };
}

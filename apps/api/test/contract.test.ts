import { M1_SUITES, M2_SUITES, M3_SUITES, M4_SUITES, registerSuites } from '@tonnage/contract-tests';
import { createFakeClock } from '@tonnage/mock-api';
import { seed } from '../src/db/seed.ts';
import { apiFixtures } from './api-fixtures.ts';
import { fastifyTransport } from './fastify-transport.ts';
import { buildTestApp } from './helpers.ts';

// The M1, M2 and M3 contract against Fastify + Postgres (B1 Ruling 2, B2 Ruling 9, B3 Ruling 9). Each suite builds its own app. The clock
// starts where the mock target's does and, as on the mock, `reset` does not rewind it: every case
// reads times relative to `clock.now()`, and truncate + seed drops all clock-dependent state.
// The M4 suites join as their tasks land; until Task 10 they run only with CONTRACT_M4=1 (Ruling 3).
const m4 = process.env.CONTRACT_M4 === '1' ? M4_SUITES : [];
registerSuites([...M1_SUITES, ...M2_SUITES, ...M3_SUITES, ...m4], async () => {
  const clock = createFakeClock(Date.UTC(2026, 10, 3, 4, 30));
  const t = await buildTestApp({ clock, env: { RATE_LIMIT: 'off' } });
  return {
    transport: fastifyTransport(t.app),
    reset: async () => {
      await t.reset();
      await seed(t.ownerDb, clock);
    },
    clock,
    fixtures: apiFixtures(t.ownerDb, clock),
    capabilities: { concurrency: true, notifications: false },
    close: () => t.close(),
  };
});

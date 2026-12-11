import { M1_SUITES, M2_SUITES, M3_SUITES, M4_SUITES, M5_SUITES, M6_SUITES, M7_SUITES, M8_SUITES, registerSuites } from '@tonnage/contract-tests';
import { createFakeClock } from '@tonnage/mock-api';
import { seed } from '../src/db/seed.ts';
import { apiFixtures } from './api-fixtures.ts';
import { fastifyTransport } from './fastify-transport.ts';
import { buildTestApp } from './helpers.ts';

// The M1–M8 contract against Fastify + Postgres (B1 Ruling 2, B2 Ruling 9, B3 Ruling 9, B4 Ruling 13, TON-62, TON-65). Each suite builds its own app. The clock
// starts where the mock target's does and, as on the mock, `reset` does not rewind it: every case
// reads times relative to `clock.now()`, and truncate + seed drops all clock-dependent state.
registerSuites([...M1_SUITES, ...M2_SUITES, ...M3_SUITES, ...M4_SUITES, ...M5_SUITES, ...M6_SUITES, ...M7_SUITES, ...M8_SUITES], async () => {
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
    capabilities: { concurrency: true, notifications: true },
    close: () => t.close(),
  };
});

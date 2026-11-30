import { createFakeClock } from '@tonnage/mock-api';
import { afterEach, describe, expect, it } from 'vitest';
import { kickOutbox } from '../src/services/notify/kick.ts';
import { startWorker, stopWorker } from '../src/worker/boss.ts';
import { TEST_NOW, buildTestApp, closeTestApps, testEnv } from './helpers.ts';

afterEach(async () => {
  await stopWorker();
  await closeTestApps();
});

/** B4 Task 8: the pg-boss worker (Ruling 8). */
describe('the worker (B4 Task 8)', () => {
  it('creates its schema, registers the sweep, receipts, purge and digest schedules in IST, kicks, and stops', async () => {
    const t = await buildTestApp({ clock: createFakeClock(TEST_NOW) });
    const boss = await startWorker({ env: testEnv(), db: t.db, clock: t.clock, log: t.app.log });
    const schema = await t.ownerDb.$client.query(`select 1 from information_schema.schemata where schema_name = 'pgboss'`);
    expect(schema.rows).toHaveLength(1);
    const schedules = (await boss.getSchedules()).map((s) => ({ name: s.name, cron: s.cron, tz: s.timezone })).sort((a, b) => a.name.localeCompare(b.name));
    expect(schedules).toEqual([
      { name: 'digest.daily', cron: '0 9 * * *', tz: 'Asia/Kolkata' },
      { name: 'outbox.drain', cron: '* * * * *', tz: 'Asia/Kolkata' },
      { name: 'outbox.purge', cron: '0 3 * * *', tz: 'Asia/Kolkata' },
      { name: 'push.receipts', cron: '*/15 * * * *', tz: 'Asia/Kolkata' },
    ]);
    kickOutbox();
    await stopWorker();
  });
});

import type { FastifyBaseLogger } from 'fastify';
import { PgBoss } from 'pg-boss';
import type { Clock } from '../clock.ts';
import type { Db } from '../db/client.ts';
import type { Env } from '../env.ts';
import { LogNotifier, type Notifier } from '../notify/notifier.ts';
import { ExpoPushSender, LogPushSender, type PushSender } from '../push/sender.ts';
import { maybeRunDigest } from '../services/notify/digest.ts';
import { setOutboxKicker } from '../services/notify/kick.ts';
import { checkReceipts, drainOutbox, purgeOld } from './drain.ts';

/**
 * The in-process worker (spec §1–§2, B4 Ruling 8): pg-boss in its own schema `pgboss`, on the
 * migration URL. Its jobs touch business data only through the app pool (`tonnage_app`), one tenant
 * at a time.
 */

export interface WorkerDeps {
  env: Env;
  db: Db;
  clock: Clock;
  log: FastifyBaseLogger;
  push?: PushSender;
  notifier?: Notifier;
}

const TZ = 'Asia/Kolkata';
const SCHEDULES = [
  { name: 'outbox.drain', cron: '* * * * *' },
  { name: 'push.receipts', cron: '*/15 * * * *' },
  { name: 'outbox.purge', cron: '0 3 * * *' },
  { name: 'digest.daily', cron: '0 9 * * *' },
] as const;

let boss: PgBoss | null = null;

export async function startWorker(deps: WorkerDeps): Promise<PgBoss> {
  if (boss) return boss;
  const { env, db, clock, log } = deps;
  const push = deps.push ?? (env.PUSH_PROVIDER === 'expo' ? new ExpoPushSender(env.EXPO_ACCESS_TOKEN) : new LogPushSender(log));
  const notifier = deps.notifier ?? new LogNotifier(log);
  const b = new PgBoss({ connectionString: env.MIGRATION_DATABASE_URL, schema: 'pgboss' });
  b.on('error', (err) => log.error({ err }, 'pg-boss error'));
  await b.start();
  for (const s of SCHEDULES) await b.createQueue(s.name);

  await b.work('outbox.drain', async () => {
    const r = await drainOutbox(db, clock.now(), { push, notifier });
    if (r.sent > 0 || r.failed > 0) log.info(r, 'outbox drained');
  });
  await b.work('push.receipts', async () => checkReceipts(db, clock.now(), push));
  await b.work('outbox.purge', async () => purgeOld(db, clock.now()));
  await b.work('digest.daily', async () => {
    const { rows } = await db.$client.query<{ id: string }>('select t as id from public.active_tenant_ids() t');
    for (const r of rows) {
      try {
        await maybeRunDigest(db, r.id, clock.now());
      } catch (err) {
        log.error({ err, tenantId: r.id }, 'aged-orders digest failed');
      }
    }
  });
  for (const s of SCHEDULES) await b.schedule(s.name, s.cron, null, { tz: TZ });

  // After a commit: one drain soon, however many requests asked.
  setOutboxKicker(() => {
    b.send('outbox.drain', null, { singletonKey: 'outbox' }).catch((err: unknown) => log.error({ err }, 'outbox kick failed'));
  });
  boss = b;
  return b;
}

export async function stopWorker(): Promise<void> {
  setOutboxKicker(null);
  const b = boss;
  boss = null;
  if (b) await b.stop({ graceful: true, timeout: 10_000 });
}

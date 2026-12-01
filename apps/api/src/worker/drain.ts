import { renderNotification } from '@tonnage/shared';
import { and, asc, eq, inArray, isNotNull, lt, lte, sql } from 'drizzle-orm';
import { type Db, type Tx, withTenant } from '../db/client.ts';
import { notificationOutbox, notifications, pushDevices, users } from '../db/schema/index.ts';
import type { Notifier, WhatsAppMessage } from '../notify/notifier.ts';
import type { PushMessageOut, PushSender } from '../push/sender.ts';
import { toNotification } from '../services/notify/views.ts';

/**
 * The worker's jobs (B4 Ruling 8). Each tenant is handled in its own `withTenant` transaction as
 * `tonnage_app`; the tenant list comes only from the two `security definer` functions.
 */

export interface Senders {
  push: PushSender;
  notifier: Notifier;
}

const BATCH = 100;
const MAX_ATTEMPTS = 6;
const BACKOFF_BASE_MS = 30_000;
const BACKOFF_CAP_MS = 60 * 60_000;
const DAY_MS = 24 * 60 * 60_000;

type OutboxRow = typeof notificationOutbox.$inferSelect;

async function tenantsDue(db: Db, now: number): Promise<string[]> {
  const res = await db.$client.query<{ id: string }>('select t as id from public.outbox_due_tenants($1) t', [new Date(now)]);
  return res.rows.map((r) => r.id);
}

async function activeTenants(db: Db): Promise<string[]> {
  const res = await db.$client.query<{ id: string }>('select t as id from public.active_tenant_ids() t');
  return res.rows.map((r) => r.id);
}

/** The pushes one outbox row becomes: one per device of its person (none: nothing to send). */
async function pushesFor(tx: Tx, row: OutboxRow): Promise<PushMessageOut[]> {
  if (row.userId === null) return [];
  const tokens = (await tx.select({ token: pushDevices.token }).from(pushDevices).where(eq(pushDevices.userId, row.userId))).map(
    (d) => d.token,
  );
  if (tokens.length === 0) return [];
  if (row.payload.type === 'sync') {
    return tokens.map((token) => ({ token, data: { type: 'sync', reason: 'tasks' }, priority: 'high' }));
  }
  if (row.notificationId === null) return [];
  const [n] = await tx.select().from(notifications).where(eq(notifications.id, row.notificationId));
  const [user] = await tx.select({ preferences: users.preferences }).from(users).where(eq(users.id, row.userId));
  if (!n || !user) return [];
  const notification = toNotification(n);
  const { title, body } = renderNotification(notification, user.preferences.unitBasis);
  return tokens.map((token) => ({ token, title, body, data: { type: 'alert', notification }, priority: 'normal' }));
}

/** Sends one row. Throws on a failure worth retrying; returns the push ticket ids to keep. */
async function sendRow(tx: Tx, row: OutboxRow, s: Senders): Promise<string[]> {
  if (row.channel === 'whatsapp') {
    await s.notifier.send(row.payload as unknown as WhatsAppMessage);
    return [];
  }
  const msgs = await pushesFor(tx, row);
  if (msgs.length === 0) return [];
  const tickets = await s.push.send(msgs);
  const ids: string[] = [];
  const errors: string[] = [];
  for (const [i, t] of tickets.entries()) {
    if (t.ok) {
      if (t.id !== undefined) ids.push(t.id);
    } else if (t.error === 'DeviceNotRegistered') {
      // A dead token: forget the phone, the row is done.
      await tx.delete(pushDevices).where(eq(pushDevices.token, msgs[i]!.token));
    } else {
      errors.push(t.error);
    }
  }
  if (errors.length > 0) throw new Error(errors.join('; '));
  return ids;
}

/**
 * `outbox.drain`: for each tenant with due rows, claims up to 100 of them `for update skip locked`
 * (two drains never send a row twice), sends them, and marks each `sent`, or retries it with
 * backoff (30 s × 2^attempts, at most 1 h) until the sixth failure makes it `failed`.
 */
export async function drainOutbox(db: Db, now: number, s: Senders): Promise<{ sent: number; failed: number }> {
  let sent = 0;
  let failed = 0;
  const at = new Date(now);
  for (const tenantId of await tenantsDue(db, now)) {
    await withTenant(db, tenantId, async (tx) => {
      const rows = await tx
        .select()
        .from(notificationOutbox)
        .where(and(eq(notificationOutbox.status, 'pending'), lte(notificationOutbox.nextAttemptAt, at)))
        .orderBy(asc(notificationOutbox.createdAt), asc(notificationOutbox.id))
        .limit(BATCH)
        .for('update', { skipLocked: true });
      for (const row of rows) {
        try {
          const ticketIds = await sendRow(tx, row, s);
          await tx
            .update(notificationOutbox)
            .set({ status: 'sent', sentAt: at, ticketIds: ticketIds.length > 0 ? ticketIds : null })
            .where(eq(notificationOutbox.id, row.id));
          sent += 1;
        } catch (e) {
          const attempts = row.attempts + 1;
          const lastError = e instanceof Error ? e.message : String(e);
          await tx
            .update(notificationOutbox)
            .set(
              attempts >= MAX_ATTEMPTS
                ? { status: 'failed', attempts, lastError }
                : { attempts, lastError, nextAttemptAt: new Date(now + Math.min(BACKOFF_BASE_MS * 2 ** attempts, BACKOFF_CAP_MS)) },
            )
            .where(eq(notificationOutbox.id, row.id));
          failed += 1;
        }
      }
    });
  }
  return { sent, failed };
}

/** `push.receipts`: the last day's tickets; a `DeviceNotRegistered` receipt drops that phone. */
export async function checkReceipts(db: Db, now: number, push: PushSender): Promise<void> {
  if (!push.receipts) return;
  for (const tenantId of await activeTenants(db)) {
    await withTenant(db, tenantId, async (tx) => {
      const rows = await tx
        .select({ ticketIds: notificationOutbox.ticketIds })
        .from(notificationOutbox)
        .where(and(eq(notificationOutbox.status, 'sent'), isNotNull(notificationOutbox.ticketIds), sql`${notificationOutbox.sentAt} > ${new Date(now - DAY_MS)}`));
      const ids = rows.flatMap((r) => r.ticketIds ?? []);
      if (ids.length === 0) return;
      const receipts = await push.receipts!(ids);
      const dead = Object.values(receipts).flatMap((r) => (!r.ok && r.error === 'DeviceNotRegistered' && r.token ? [r.token] : []));
      if (dead.length > 0) await tx.delete(pushDevices).where(inArray(pushDevices.token, dead));
    });
  }
}

/** `outbox.purge`: sent outbox rows older than 7 days, notifications older than 30 days. */
export async function purgeOld(db: Db, now: number): Promise<void> {
  for (const tenantId of await activeTenants(db)) {
    await withTenant(db, tenantId, async (tx) => {
      await tx.delete(notificationOutbox).where(and(eq(notificationOutbox.status, 'sent'), lt(notificationOutbox.createdAt, new Date(now - 7 * DAY_MS))));
      await tx.delete(notifications).where(lt(notifications.createdAt, new Date(now - 30 * DAY_MS)));
    });
  }
}

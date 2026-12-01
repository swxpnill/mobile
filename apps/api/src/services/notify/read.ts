import type { NotificationPage } from '@tonnage/shared';
import { and, count, desc, eq, gte, isNull, lt, or, sql } from 'drizzle-orm';
import type { Tx } from '../../db/client.ts';
import { notifications } from '../../db/schema/index.ts';
import { AppError } from '../../http/errors.ts';
import { toNotification } from './views.ts';

const DAY = 24 * 60 * 60 * 1000;
/** F5 Ruling 5: the list keeps 30 days, 30 rows a page. */
export const NOTIFICATION_RETENTION_MS = 30 * DAY;
export const NOTIFICATION_PAGE = 30;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const encodeCursor = (createdAt: Date, id: string) => `${createdAt.toISOString()}|${id}`;

function decodeCursor(cursor: string): { createdAt: Date; id: string } {
  const [createdAt, id, extra] = cursor.split('|');
  const at = createdAt ? Date.parse(createdAt) : NaN;
  if (!createdAt || !id || extra !== undefined || Number.isNaN(at) || !UUID.test(id)) {
    throw new AppError(422, 'VALIDATION', [{ path: ['cursor'], message: 'Invalid cursor' }]);
  }
  return { createdAt: new Date(at), id };
}

const kept = (userId: string, now: number) =>
  and(eq(notifications.userId, userId), gte(notifications.createdAt, new Date(now - NOTIFICATION_RETENTION_MS)));

/** This person's notifications still kept, newest first, one page. */
export async function listNotifications(
  tx: Tx,
  userId: string,
  now: number,
  cursor: string | undefined,
): Promise<NotificationPage> {
  const after = cursor ? decodeCursor(cursor) : null;
  const rows = await tx
    .select()
    .from(notifications)
    .where(
      and(
        kept(userId, now),
        after
          ? or(
              lt(notifications.createdAt, after.createdAt),
              and(eq(notifications.createdAt, after.createdAt), sql`${notifications.id} < ${after.id}`),
            )
          : undefined,
      ),
    )
    .orderBy(desc(notifications.createdAt), desc(notifications.id))
    .limit(NOTIFICATION_PAGE + 1);
  const items = rows.slice(0, NOTIFICATION_PAGE);
  const last = items.at(-1);
  const nextCursor = rows.length > NOTIFICATION_PAGE && last ? encodeCursor(last.createdAt, last.id) : null;
  return { items: items.map(toNotification), nextCursor };
}

export async function unreadCount(tx: Tx, userId: string, now: number): Promise<number> {
  const [row] = await tx
    .select({ n: count() })
    .from(notifications)
    .where(and(kept(userId, now), isNull(notifications.readAt)));
  return row?.n ?? 0;
}

export async function markAllRead(tx: Tx, userId: string, now: number): Promise<void> {
  await tx
    .update(notifications)
    .set({ readAt: new Date(now) })
    .where(and(eq(notifications.userId, userId), isNull(notifications.readAt)));
}

/** Sets `readAt` once; another person's (or an unknown) id is 404. */
export async function markRead(tx: Tx, userId: string, now: number, id: string | undefined) {
  if (!id || !UUID.test(id)) throw new AppError(404, 'NOT_FOUND');
  const [row] = await tx
    .update(notifications)
    .set({ readAt: sql`coalesce(${notifications.readAt}, ${new Date(now)})` })
    .where(and(eq(notifications.id, id), eq(notifications.userId, userId)))
    .returning();
  if (!row) throw new AppError(404, 'NOT_FOUND');
  return toNotification(row);
}

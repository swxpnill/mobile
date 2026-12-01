import type { Notification } from '@tonnage/shared';

interface NotificationRow {
  id: string;
  kind: string;
  data: Record<string, unknown>;
  deepLink: string;
  readAt: Date | null;
  createdAt: Date;
}

/** The wire shape of a row (strictly checked by `notificationSchema`). */
export function toNotification(n: NotificationRow): Notification {
  return {
    id: n.id,
    kind: n.kind,
    data: n.data,
    deepLink: n.deepLink,
    readAt: n.readAt ? n.readAt.toISOString() : null,
    createdAt: n.createdAt.toISOString(),
  } as Notification;
}

import type { PushMessage } from '@tonnage/shared';
import type { FastifyBaseLogger } from 'fastify';
import { Expo, type ExpoPushMessage } from 'expo-server-sdk';

/** One push to one device token: an alert with its rendered copy, or a data-only sync. */
export interface PushMessageOut {
  token: string;
  title?: string;
  body?: string;
  data: PushMessage['message'];
  priority: 'high' | 'normal';
}

/** What the push service answered for one message, in send order. */
export type PushTicket = { ok: true; id?: string } | { ok: false; error: string };

/** A receipt for a ticket id (Expo keeps them about a day). */
export type PushReceipt = { ok: true } | { ok: false; error: string; token?: string };

/** The push seam (B4 Ruling 8): log-only by default, Expo Push when `PUSH_PROVIDER=expo`. */
export interface PushSender {
  send(msgs: PushMessageOut[]): Promise<PushTicket[]>;
  receipts?(ids: string[]): Promise<Record<string, PushReceipt>>;
}

/** Logs and accepts every message; the default, and the only sender that takes `mock:` tokens. */
export class LogPushSender implements PushSender {
  constructor(private readonly log: Pick<FastifyBaseLogger, 'info'>) {}

  async send(msgs: PushMessageOut[]): Promise<PushTicket[]> {
    for (const m of msgs) this.log.info({ channel: 'push', token: m.token, type: m.data.type, title: m.title }, 'push (log only)');
    return msgs.map(() => ({ ok: true }));
  }
}

/** Expo Push through `expo-server-sdk`. Tokens Expo would refuse are answered as errors, not sent. */
export class ExpoPushSender implements PushSender {
  private readonly expo: Expo;

  constructor(accessToken?: string) {
    this.expo = new Expo(accessToken ? { accessToken } : {});
  }

  async send(msgs: PushMessageOut[]): Promise<PushTicket[]> {
    const out: PushTicket[] = msgs.map(() => ({ ok: false, error: 'DeviceNotRegistered' }));
    const valid = msgs.map((m, i) => ({ m, i })).filter(({ m }) => Expo.isExpoPushToken(m.token));
    const toExpo = ({ m }: { m: PushMessageOut }): ExpoPushMessage => ({
      to: m.token,
      data: m.data as unknown as Record<string, unknown>,
      priority: m.priority,
      ...(m.data.type === 'sync' ? { contentAvailable: true } : { title: m.title, body: m.body, sound: 'default' }),
    });
    for (let start = 0; start < valid.length; start += Expo.pushNotificationChunkSizeLimit) {
      const chunk = valid.slice(start, start + Expo.pushNotificationChunkSizeLimit);
      const tickets = await this.expo.sendPushNotificationsAsync(chunk.map(toExpo));
      tickets.forEach((t, k) => {
        out[chunk[k]!.i] = t.status === 'ok' ? { ok: true, id: t.id } : { ok: false, error: t.details?.error ?? t.message };
      });
    }
    return out;
  }

  async receipts(ids: string[]): Promise<Record<string, PushReceipt>> {
    const out: Record<string, PushReceipt> = {};
    for (const chunk of this.expo.chunkPushNotificationReceiptIds(ids)) {
      const got = await this.expo.getPushNotificationReceiptsAsync(chunk);
      for (const [id, r] of Object.entries(got)) {
        out[id] =
          r.status === 'ok'
            ? { ok: true }
            : { ok: false, error: r.details?.error ?? r.message, ...(r.details?.expoPushToken ? { token: r.details.expoPushToken } : {}) };
      }
    }
    return out;
  }
}

import { and, eq, or, sql } from 'drizzle-orm';
import type { Tx } from '../../db/client.ts';
import { pushDevices } from '../../db/schema/index.ts';

/**
 * One token per phone: registering moves it to the new person (a person switch on one phone), and a
 * token that was on another device id goes with the old row. Serialised per tenant so two
 * registrations never trip the unique indexes.
 */
export async function registerDevice(
  tx: Tx,
  a: { tenantId: string; userId: string; now: number },
  deviceId: string,
  token: string,
): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`push-devices:${a.tenantId}`}, 0))`);
  await tx
    .delete(pushDevices)
    .where(and(eq(pushDevices.tenantId, a.tenantId), or(eq(pushDevices.deviceId, deviceId), eq(pushDevices.token, token))));
  await tx
    .insert(pushDevices)
    .values({ tenantId: a.tenantId, userId: a.userId, deviceId, token, updatedAt: new Date(a.now) });
}

/** Removes this person's row for the device (someone else's row is left alone). */
export async function removeDevice(tx: Tx, tenantId: string, userId: string, deviceId: string): Promise<void> {
  await tx
    .delete(pushDevices)
    .where(and(eq(pushDevices.tenantId, tenantId), eq(pushDevices.userId, userId), eq(pushDevices.deviceId, deviceId)));
}

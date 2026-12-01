import { and, eq } from 'drizzle-orm';
import type { Tx } from '../../db/client.ts';
import { parties } from '../../db/schema/index.ts';
import { AppError } from '../../http/errors.ts';

/** A broker party of the caller's tenant (RLS); anything else (a customer, no such id) is 404. */
export async function findBroker(tx: Tx, id: string | undefined, lock = false) {
  if (id === undefined) throw new AppError(404, 'NOT_FOUND');
  const q = tx
    .select({
      id: parties.id,
      name: parties.name,
      city: parties.city,
      defaultCommissionPerMt: parties.defaultCommissionPerMt,
      active: parties.active,
    })
    .from(parties)
    .where(and(eq(parties.id, id), eq(parties.type, 'broker')));
  const [p] = lock ? await q.for('no key update') : await q;
  if (!p) throw new AppError(404, 'NOT_FOUND');
  return p;
}

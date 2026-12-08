import type { Device } from '@tonnage/shared';
import { notFound, unauthenticated } from '../errors.ts';
import { type HandlerCtx, route, type RouteDef } from '../router.ts';
import { type PersonAuth, revokeDevice } from '../sessions.ts';

function personOf(ctx: HandlerCtx<unknown, unknown>): PersonAuth {
  if (!ctx.person) throw unauthenticated();
  return ctx.person;
}

/** Settings → Security → Signed-in phones (TON-62 PR 2): the person's own phones only. */
export const deviceRoutes: RouteDef[] = [
  route('GET', '/v1/devices', {
    person: true,
    async handler(ctx) {
      const p = personOf(ctx);
      const items: Device[] = ctx.state.personDevices
        .filter((d) => d.personId === p.person.id && d.revokedAt === null)
        .sort((a, b) => b.lastSeenAt.localeCompare(a.lastSeenAt) || a.id.localeCompare(b.id))
        .map((d) => ({
          id: d.id,
          name: d.name,
          createdAt: d.createdAt,
          lastSeenAt: d.lastSeenAt,
          current: d.id === p.deviceId,
        }));
      return { body: { items } };
    },
  }),

  route('DELETE', '/v1/devices/:id', {
    person: true,
    transactional: true,
    async handler(ctx) {
      const p = personOf(ctx);
      const d = ctx.state.personDevices.find(
        (x) => x.id === ctx.params.id && x.personId === p.person.id,
      );
      if (!d) throw notFound(); // someone else's phone or no such phone: never confirm it exists
      revokeDevice(ctx.state, p.person.id, d.id, ctx.now); // idempotent: an already signed-out phone stays so
      return { status: 204 };
    },
  }),
];

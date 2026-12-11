import { describe, expect, it } from 'vitest';
import { dispatchBoardSchema, userSchema } from '@tonnage/shared';
import { PEOPLE, PLANT, type TargetFactory, call, expectOk, newKey, tokenFor, useTarget } from '../harness.ts';
import { canvasWithTruck, getTruck } from './sync.contract.ts';

/**
 * TON-57 Ruling 11: a truck's detail lists the active supervisors of its plant (name, mobile,
 * whether they have signed in yet), so the office can call or message them. The board does not.
 */
export function register(factory: TargetFactory): void {
  describe('contract: the plant supervisors on a truck (TON-57)', () => {
    const target = useTarget(factory);

    it('a Birchwood truck lists Rohit only: Sameer works at Ashwood, Dinesh at Cedarwood', async () => {
      const t = target();
      const { owner, truck } = await canvasWithTruck(t);
      expect(truck.supervisors).toEqual([
        { id: PEOPLE.rohit.id, name: 'Rohit Singh', mobile: '+919100000014', invited: false },
      ]);
      expect((await getTruck(t, owner, truck.id)).supervisors).toEqual(truck.supervisors);
    });

    it('sorted by name; one who never signed in is marked invited; a deactivated one is left out', async () => {
      const t = target();
      const { owner, truck } = await canvasWithTruck(t);
      const naveen = expectOk(
        await call(t, 'POST', '/v1/users', {
          token: owner,
          idempotencyKey: newKey(),
          body: { name: 'Naveen Nair', email: 'naveen.nair@acme.example', mobile: '9100000050', role: 'supervisor', plantIds: [PLANT.birchwood] },
        }),
        userSchema,
        201,
      );
      expect((await getTruck(t, owner, truck.id)).supervisors).toEqual([
        { id: naveen.id, name: 'Naveen Nair', mobile: '+919100000050', invited: true },
        { id: PEOPLE.rohit.id, name: 'Rohit Singh', mobile: '+919100000014', invited: false },
      ]);

      expect((await call(t, 'POST', `/v1/users/${PEOPLE.rohit.id}/deactivate`, { token: owner })).status).toBe(200);
      expect((await getTruck(t, owner, truck.id)).supervisors.map((s) => s.name)).toEqual(['Naveen Nair']);
    });

    it('the plant head sees them too (a phone number is not money)', async () => {
      const t = target();
      const { truck } = await canvasWithTruck(t);
      const kavya = await tokenFor(t, PEOPLE.kavya);
      expect((await getTruck(t, kavya, truck.id)).supervisors.map((s) => s.name)).toEqual(['Rohit Singh']);
    });

    it('the Dispatch board carries no supervisors', async () => {
      const t = target();
      const { owner, truck } = await canvasWithTruck(t);
      const board = expectOk(await call(t, 'GET', '/v1/dispatch', { token: owner }), dispatchBoardSchema);
      const item = board.items.find((x) => x.id === truck.id)!;
      expect(item).toBeDefined();
      expect('supervisors' in item).toBe(false);
    });
  });
}

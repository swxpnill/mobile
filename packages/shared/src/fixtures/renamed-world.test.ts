import { describe, expect, it } from 'vitest';
import { renameSampleWorld } from './renamed-world.ts';
import { SAMPLE_MASTERS } from './sample-masters.ts';
import { SAMPLE_WORLD } from './sample-world.ts';

const VALUES = {
  'Acme Group': 'Test Group',
  ALP: 'TST',
  'Rahul Mehta': 'Tara Owner',
  '+919100067890': '+919999967890',
  'R.K. Mehra': 'Bee Broker',
};

describe('renameSampleWorld', () => {
  const { world, masters } = renameSampleWorld(VALUES);

  it('swaps whole values in the world and the masters', () => {
    expect(world.tenant.name).toBe('Test Group');
    expect(world.companies[0]!.code).toBe('TST');
    expect(world.users.find((u) => u.role === 'owner')!.name).toBe('Tara Owner');
    expect(masters.parties.some((p) => p.name === 'Bee Broker')).toBe(true);
  });

  it('changes a value everywhere it appears (a user mobile that is also a contact number)', () => {
    expect(world.users.some((u) => u.mobile === '+919999967890')).toBe(true);
    const numbers = masters.parties.flatMap((p) => p.contacts.flatMap((c) => c.numbers.map((n) => n.number)));
    expect(numbers).toContain('+919999967890');
    expect(JSON.stringify([world, masters])).not.toContain('+919100067890');
  });

  it('product company codes follow the renamed codes', () => {
    const codes = new Set(world.companies.map((c) => c.code));
    for (const p of masters.products) for (const code of p.companyCodes) expect(codes.has(code)).toBe(true);
  });

  it('never touches ids or parts of a string', () => {
    expect(world.ids).toEqual(SAMPLE_WORLD.ids);
    expect(masters.ids).toEqual(SAMPLE_MASTERS.ids);
    expect(world.companies[0]!.orderPrefix).toBe('SO-ALP');
  });

  it('leaves the sample world untouched, and no values means no change', () => {
    expect(SAMPLE_WORLD.tenant.name).toBe('Acme Group');
    expect(renameSampleWorld({})).toEqual({ world: SAMPLE_WORLD, masters: SAMPLE_MASTERS });
  });
});

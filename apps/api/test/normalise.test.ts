import { SAMPLE_MASTERS, SAMPLE_WORLD } from '@tonnage/shared';
import { v7 as uuidv7 } from 'uuid';
import { describe, expect, it } from 'vitest';
import { normaliseIds } from './support/normalise.ts';

const { ALP, BRM } = SAMPLE_WORLD.ids.companies;

describe('the parity normaliser (R2)', () => {
  it('renumbers minted ids by first appearance, also inside strings, whatever the key order', () => {
    const a = uuidv7();
    const b = uuidv7();
    expect(normaliseIds({ y: [a, b], x: `${b}|cursor` })).toEqual({ x: '#1|cursor', y: ['#2', '#1'] });
  });

  it('keeps ids both sides were seeded with, so a wrong company, person or master is a difference', () => {
    const rahul = SAMPLE_WORLD.ids.users.rahul;
    const sunrise = SAMPLE_MASTERS.ids.parties.sunrise;
    expect(normaliseIds({ companyId: ALP, createdBy: rahul, partyId: sunrise })).toEqual({
      companyId: ALP,
      createdBy: rahul,
      partyId: sunrise,
    });
    expect(normaliseIds({ companyId: ALP })).not.toEqual(normaliseIds({ companyId: BRM }));
  });
});

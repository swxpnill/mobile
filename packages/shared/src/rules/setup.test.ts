import { describe, expect, it } from 'vitest';
import { type SetupFacts, setupStatus } from './setup.ts';

const EMPTY: SetupFacts = {
  companies: [],
  plants: [],
  products: 0,
  customers: 0,
  brokers: 0,
  transporters: 0,
  teammates: 0,
  firstOrderNumber: null,
};
const OFFERED = { offered: true, dismissed: false, skipped: [] as never[] };
const step = (s: ReturnType<typeof setupStatus>, key: string) => s.steps.find((x) => x.key === key)!;

describe('setupStatus', () => {
  it('empty business: all todo, next company, doneCount 0, firstOrder waits for products and customers', () => {
    const s = setupStatus(EMPTY, OFFERED);
    expect(s.steps.map((x) => x.state)).toEqual(Array(7).fill('todo'));
    expect(s).toMatchObject({ next: 'company', doneCount: 0, total: 7, complete: false, offered: true, dismissed: false });
    expect(step(s, 'firstOrder').waitingFor).toEqual(['products', 'customers']);
    expect(s.steps.filter((x) => x.skippable).map((x) => x.key)).toEqual(['partners', 'team']);
  });

  it('summaries', () => {
    const s = setupStatus(
      {
        companies: [{ name: 'Alpha Ispat Pvt Ltd', code: 'ALP' }, { name: 'Beta Rolling Mills', code: 'BRM' }],
        plants: [{ name: 'Birchwood', location: 'Raipur' }],
        products: 3,
        customers: 2,
        brokers: 1,
        transporters: 1,
        teammates: 3,
        firstOrderNumber: 'SO-2612-0001',
      },
      OFFERED,
    );
    expect(s.steps.map((x) => x.summary)).toEqual([
      'Alpha Ispat · ALP',
      'Birchwood, Raipur',
      '3 products',
      '2 customers',
      '1 broker, 1 transporter',
      '3 people',
      'SO-2612-0001',
    ]);
    const one = setupStatus({ ...EMPTY, products: 1, customers: 1, brokers: 2, teammates: 1 }, OFFERED);
    expect([step(one, 'products'), step(one, 'customers'), step(one, 'partners'), step(one, 'team')].map((x) => x.summary)).toEqual([
      '1 product',
      '1 customer',
      '2 brokers',
      '1 person',
    ]);
    expect(step(one, 'company').summary).toBeNull();
  });

  it('done wins over skipped', () => {
    const s = setupStatus({ ...EMPTY, brokers: 1 }, { ...OFFERED, skipped: ['partners'] });
    expect(step(s, 'partners').state).toBe('done');
  });

  it('skipped counts toward doneCount; complete when all done or skipped', () => {
    const facts: SetupFacts = {
      ...EMPTY,
      companies: [{ name: 'Alpha Ispat Pvt Ltd', code: 'ALP' }],
      plants: [{ name: 'Birchwood', location: 'Raipur' }],
      products: 1,
      customers: 1,
      firstOrderNumber: 'SO-1',
    };
    const s = setupStatus(facts, { ...OFFERED, skipped: ['partners', 'team'] });
    expect(step(s, 'team').state).toBe('skipped');
    expect(s).toMatchObject({ doneCount: 7, complete: true, next: null });
  });

  it('next skips steps waiting for others', () => {
    const s = setupStatus(
      { ...EMPTY, companies: [{ name: 'A', code: 'A' }], plants: [{ name: 'P', location: 'L' }], products: 1 },
      OFFERED,
    );
    expect(s.next).toBe('customers');
    expect(step(s, 'firstOrder').waitingFor).toEqual(['customers']);
  });

  it('plant is never next before a company exists', () => {
    const s = setupStatus({ ...EMPTY, products: 1, customers: 1 }, OFFERED);
    expect(s.next).toBe('company');
    expect(step(s, 'plant').waitingFor).toEqual(['company']);
  });
});

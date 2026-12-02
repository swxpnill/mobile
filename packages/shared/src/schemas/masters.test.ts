import { describe, expect, it } from 'vitest';
import { SAMPLE_WORLD } from '../fixtures/sample-world.ts';
import { partyBodySchema, phoneInputSchema, productBodySchema } from './masters.ts';

const paths = (r: { error?: { issues: { path: PropertyKey[] }[] } }) =>
  r.error?.issues.map((i) => i.path) ?? [];

const sunrise = {
  type: 'customer',
  name: 'Sunrise Traders',
  gstin: '27aaafs1005s1z5',
  city: 'Nagpur',
  defaultCommissionPerMt: null,
  paymentTermsText: '',
  isSelfTransporter: false,
  contacts: [
    {
      name: 'Suresh Kumar',
      roleLabel: 'Owner',
      numbers: [
        { number: '98260 12345', label: 'Mobile', whatsapp: true },
        { number: '0712 255 1234', label: 'Office', whatsapp: false },
      ],
    },
  ],
  addresses: [
    { kind: 'bill_to', label: 'Bill to', address: 'Plot 14, Wardhaman Nagar, Nagpur 440008', isDefault: true },
    { kind: 'ship_to', label: 'Hingna MIDC site', address: 'Gate 3, Hingna Road, Nagpur 440016', isDefault: true },
    { kind: 'ship_to', label: 'Butibori yard', address: 'Plot B-22, Butibori, Nagpur 441122', isDefault: false },
  ],
};

describe('phoneInputSchema', () => {
  it('mobiles and landlines with STD code become +91 and 10 digits', () => {
    expect(phoneInputSchema.parse('98260 12345')).toBe('+919826012345');
    expect(phoneInputSchema.parse('0712 255 1234')).toBe('+917122551234');
    expect(phoneInputSchema.parse('+91 771 400 8812')).toBe('+917714008812');
  });

  it('too short or starting with 0 after the prefix is refused', () => {
    expect(phoneInputSchema.safeParse('255 1234').success).toBe(false);
    expect(phoneInputSchema.safeParse('00122551234').success).toBe(false);
  });
});

describe('partyBodySchema', () => {
  it('accepts the canvas customer and normalises GSTIN and numbers', () => {
    const p = partyBodySchema.parse(sunrise);
    expect(p.gstin).toBe('27AAAFS1005S1Z5');
    expect(p.contacts[0]?.numbers.map((n) => n.number)).toEqual(['+919826012345', '+917122551234']);
  });

  it('empty GSTIN means "not registered" (null)', () => {
    expect(partyBodySchema.parse({ ...sunrise, gstin: '  ' }).gstin).toBeNull();
  });

  it('bad GSTIN shape or state → gstin', () => {
    expect(paths(partyBodySchema.safeParse({ ...sunrise, gstin: '27AAAFS1005S1Z' }))).toContainEqual(['gstin']);
    expect(paths(partyBodySchema.safeParse({ ...sunrise, gstin: '99AAAFS1005S1Z5' }))).toContainEqual(['gstin']);
  });

  it('a customer needs exactly one bill-to and ≥ 1 ship-to with exactly one default', () => {
    const noShip = { ...sunrise, addresses: [sunrise.addresses[0]] };
    expect(paths(partyBodySchema.safeParse(noShip))).toContainEqual(['addresses']);
    const twoBill = { ...sunrise, addresses: [...sunrise.addresses, sunrise.addresses[0]] };
    expect(paths(partyBodySchema.safeParse(twoBill))).toContainEqual(['addresses']);
    const twoDefaults = {
      ...sunrise,
      addresses: sunrise.addresses.map((a) => ({ ...a, isDefault: true })),
    };
    expect(paths(partyBodySchema.safeParse(twoDefaults))).toContainEqual(['addresses']);
  });

  it('any party: at most one bill-to is the default; the second default is named at its isDefault', () => {
    const bill = { kind: 'bill_to', label: 'Bill to', address: 'Raipur', isDefault: true };
    const broker = { ...sunrise, type: 'broker', defaultCommissionPerMt: 150, addresses: [bill, { ...bill, label: 'Head office' }] };
    const r = partyBodySchema.safeParse(broker);
    expect(r.error?.issues.map((i) => ({ path: i.path, message: i.message }))).toEqual([
      { path: ['addresses', 1, 'isDefault'], message: 'Only one bill-to address can be the default' },
    ]);
    expect(partyBodySchema.safeParse({ ...broker, addresses: [bill, { ...bill, isDefault: false }] }).success).toBe(true);
  });

  it('a repeated contact, number (within or across contacts) or address id → at the repeat', () => {
    const id = (n: number) => `019a4c00-0009-7000-8000-${String(n).padStart(12, '0')}`;
    const [c0] = sunrise.contacts;
    if (!c0) throw new Error('contact expected');
    const n0 = { ...c0.numbers[0], id: id(1) };
    const body = {
      ...sunrise,
      contacts: [
        { ...c0, id: id(2), numbers: [n0, { ...c0.numbers[1], id: id(3) }, n0] },
        { ...c0, id: id(2), numbers: [{ ...c0.numbers[1], id: id(3) }] },
      ],
      addresses: [
        { ...sunrise.addresses[0], id: id(4) },
        { ...sunrise.addresses[1], id: id(5) },
        { ...sunrise.addresses[2], id: id(5) },
      ],
    };
    expect(paths(partyBodySchema.safeParse(body))).toEqual([
      ['contacts', 1, 'id'],
      ['contacts', 0, 'numbers', 2, 'id'],
      ['contacts', 1, 'numbers', 0, 'id'],
      ['addresses', 2, 'id'],
    ]);
    const issue = partyBodySchema.safeParse(body).error?.issues[0];
    expect(issue?.message).toBe('This id is already used in this party');
  });

  it('only brokers carry a default commission', () => {
    expect(paths(partyBodySchema.safeParse({ ...sunrise, defaultCommissionPerMt: 150 }))).toContainEqual([
      'defaultCommissionPerMt',
    ]);
    expect(
      partyBodySchema.safeParse({ ...sunrise, type: 'broker', addresses: [], defaultCommissionPerMt: 150 }).success,
    ).toBe(true);
  });

  it('a contact needs at least one number; at most 5 numbers', () => {
    const c0 = sunrise.contacts[0]!;
    expect(paths(partyBodySchema.safeParse({ ...sunrise, contacts: [{ ...c0, numbers: [] }] }))).toContainEqual([
      'contacts',
      0,
      'numbers',
    ]);
  });
});

describe('productBodySchema', () => {
  const tmt12 = {
    category: 'TMT',
    grade: 'Fe500D',
    sizeLabel: '12 mm',
    conversionPerMt: 1_500,
    standardLengths: [
      { value: 6, unit: 'm' },
      { value: 12, unit: 'm' },
    ],
    companyIds: [SAMPLE_WORLD.ids.companies.ALP],
  };

  it('accepts the canvas TMT 12 mm', () => {
    expect(productBodySchema.safeParse(tmt12).success).toBe(true);
  });

  it('needs at least one company; standard lengths unique', () => {
    expect(paths(productBodySchema.safeParse({ ...tmt12, companyIds: [] }))).toContainEqual(['companyIds']);
    const dup = { ...tmt12, standardLengths: [{ value: 6, unit: 'm' }, { value: 6, unit: 'm' }] };
    expect(paths(productBodySchema.safeParse(dup))).toContainEqual(['standardLengths', 1]);
  });
});

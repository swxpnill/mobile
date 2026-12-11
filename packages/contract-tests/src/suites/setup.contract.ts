import { describe, expect, it } from 'vitest';
import {
  companySchema,
  createTenantResponseSchema,
  setupStatusSchema,
  userSchema,
  type SetupStatus,
} from '@tonnage/shared';
import {
  PEOPLE,
  type ContractTarget,
  type TargetFactory,
  call,
  expectError,
  expectOk,
  newKey,
  registerAndVerify,
  tokenFor,
  useTarget,
} from '../harness.ts';
import { createOrder } from './orders.contract.ts';

const MEERA = { name: 'Meera Kumar', email: 'meera@kumarsteels.example', mobile: '+919900000011', password: 'steel-raipur-26' };
const VIJAY = { name: 'Vijay Rao', email: 'vijay@raometals.example', mobile: '+919900000013', password: 'steel-raipur-26' };

const setup = async (t: ContractTarget, token: string): Promise<SetupStatus> =>
  expectOk(await call(t, 'GET', '/v1/setup', { token }), setupStatusSchema);
const post = (t: ContractTarget, token: string, path: string, body?: object) =>
  call(t, 'POST', path, { token, idempotencyKey: newKey(), ...(body ? { body } : {}) });
const state = (s: SetupStatus, key: string) => s.steps.find((x) => x.key === key)!;

/** A business made by sign-up (TON-62): the guide is offered to its owner. */
async function newBusiness(t: ContractTarget): Promise<string> {
  const v = await registerAndVerify(t, MEERA);
  const created = expectOk(
    await call(t, 'POST', '/v1/tenants', {
      token: v.accessToken,
      body: { personName: 'Meera Kumar', tenantName: 'Kumar Steels' },
    }),
    createTenantResponseSchema,
    201,
  );
  return created.accessToken;
}

async function addCompany(t: ContractTarget, owner: string) {
  return expectOk(
    await post(t, owner, '/v1/companies', {
      code: 'KSL',
      name: 'Kumar Steels Pvt Ltd',
      gstin: '22AAACS1234A1Z5',
      orderPrefix: 'SO-KSL',
    }),
    companySchema,
    201,
  );
}

const partyBase = {
  gstin: null,
  city: 'Raipur',
  paymentTermsText: '',
  isSelfTransporter: false,
  contacts: [],
};
const customer = {
  ...partyBase,
  type: 'customer',
  name: 'Test Buyer',
  defaultCommissionPerMt: null,
  addresses: [
    { kind: 'bill_to', label: 'Bill to', address: 'Plot 1, Raipur 492001', isDefault: true },
    { kind: 'ship_to', label: 'Site', address: 'Site 1, Raipur 492001', isDefault: true },
  ],
};
const broker = {
  ...partyBase,
  type: 'broker',
  name: 'Test Broker',
  defaultCommissionPerMt: 100,
  addresses: [],
};

export function register(factory: TargetFactory): void {
  describe('contract: setup', () => {
    const target = useTarget(factory);

    it('a business created by sign-up is offered the guide, all todo', async () => {
      const t = target();
      const s = await setup(t, await newBusiness(t));
      expect(s).toMatchObject({
        offered: true,
        dismissed: false,
        complete: false,
        doneCount: 0,
        total: 7,
        next: 'company',
      });
      expect(s.steps.map((x) => x.state)).toEqual(Array(7).fill('todo'));
    });

    it('steps tick from real data', async () => {
      const t = target();
      const owner = await newBusiness(t);
      const company = await addCompany(t, owner);
      let s = await setup(t, owner);
      expect(state(s, 'company')).toMatchObject({ state: 'done', summary: 'Kumar Steels · KSL' });
      expect(s.next).toBe('plant');
      expect(
        (
          await post(t, owner, '/v1/plants', {
            companyId: company.id,
            name: 'Elmwood',
            location: 'Raipur',
          })
        ).status,
      ).toBe(201);
      const product = {
        category: 'TMT',
        grade: 'Fe500D',
        sizeLabel: '12 mm',
        conversionPerMt: 500,
        standardLengths: [{ value: 12, unit: 'm' }],
        companyIds: [company.id],
      };
      expect((await post(t, owner, '/v1/products', product)).status).toBe(201);
      s = await setup(t, owner);
      expect(state(s, 'plant')).toMatchObject({ state: 'done', summary: 'Elmwood, Raipur' });
      expect(state(s, 'products')).toMatchObject({ state: 'done', summary: '1 product' });
      expect(state(s, 'firstOrder').waitingFor).toEqual(['customers']);
      expect((await post(t, owner, '/v1/parties', customer)).status).toBe(201);
      s = await setup(t, owner);
      expect(state(s, 'customers')).toMatchObject({ state: 'done', summary: '1 customer' });
      expect(state(s, 'firstOrder').waitingFor).toEqual([]);
      expect(s.doneCount).toBe(4);
    });

    it('skip partners, then a broker makes it done; unskip', async () => {
      const t = target();
      const owner = await newBusiness(t);
      let s = expectOk(
        await post(t, owner, '/v1/setup/skip', { step: 'partners' }),
        setupStatusSchema,
      );
      expect(state(s, 'partners').state).toBe('skipped');
      expect(s.doneCount).toBe(1);
      s = expectOk(
        await post(t, owner, '/v1/setup/unskip', { step: 'partners' }),
        setupStatusSchema,
      );
      expect(state(s, 'partners').state).toBe('todo');
      await post(t, owner, '/v1/setup/skip', { step: 'partners' });
      expect((await post(t, owner, '/v1/parties', broker)).status).toBe(201);
      s = await setup(t, owner);
      expect(state(s, 'partners')).toMatchObject({ state: 'done', summary: '1 broker' });
    });

    it('only partners and team can be skipped', async () => {
      const t = target();
      const owner = await newBusiness(t);
      const body = expectError(
        await post(t, owner, '/v1/setup/skip', { step: 'company' }),
        422,
        'VALIDATION',
      );
      expect(JSON.stringify(body.details)).toContain('step');
    });

    it('an invitation ticks team; a declined one alone does not', async () => {
      const t = target();
      const owner = await newBusiness(t);
      const inv = expectOk(
        await post(t, owner, '/v1/users', {
          name: 'Vijay Rao',
          email: VIJAY.email,
          mobile: VIJAY.mobile,
          role: 'city_staff',
          plantIds: [],
        }),
        userSchema,
        201,
      );
      expect(state(await setup(t, owner), 'team')).toMatchObject({
        state: 'done',
        summary: '1 person',
      });
      const vijay = await registerAndVerify(t, VIJAY);
      expect(
        (await call(t, 'POST', `/v1/invitations/${inv.id}/decline`, { token: vijay.accessToken }))
          .status,
      ).toBe(204);
      expect(state(await setup(t, owner), 'team').state).toBe('todo');
    });

    it('dismiss then show', async () => {
      const t = target();
      const owner = await newBusiness(t);
      expect(expectOk(await post(t, owner, '/v1/setup/dismiss'), setupStatusSchema).dismissed).toBe(
        true,
      );
      expect((await setup(t, owner)).dismissed).toBe(true);
      expect(expectOk(await post(t, owner, '/v1/setup/show'), setupStatusSchema).dismissed).toBe(
        false,
      );
    });

    it('the sample business is not offered; its first order ticks step 7', async () => {
      const t = target();
      const owner = await tokenFor(t, PEOPLE.rahul);
      let s = await setup(t, owner);
      expect(s.offered).toBe(false);
      expect(state(s, 'firstOrder').state).toBe('todo');
      expect((await createOrder(t, owner)).status).toBe(201);
      s = await setup(t, owner);
      expect(state(s, 'firstOrder').state).toBe('done');
    });

    it('other roles are refused', async () => {
      const t = target();
      for (const who of [PEOPLE.pooja, PEOPLE.kavya, PEOPLE.rohit]) {
        expectError(
          await call(t, 'GET', '/v1/setup', { token: await tokenFor(t, who) }),
          403,
          'FORBIDDEN',
        );
      }
    });

    it('complete when every step is done or skipped', async () => {
      const t = target();
      const owner = await tokenFor(t, PEOPLE.rahul); // the sample business has steps 1–6
      expect((await createOrder(t, owner)).status).toBe(201);
      const s = await setup(t, owner);
      expect(s).toMatchObject({ complete: true, doneCount: 7, next: null });
    });
  });
}

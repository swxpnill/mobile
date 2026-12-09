import type { Role } from '../roles.ts';

/**
 * The canvas sample world as plain data. UUIDs are hard-coded, stable and UUIDv7-shaped so that
 * tests, the mock API and the B1 seed all refer to the same records.
 */
const ids = {
  tenant: '019a4c00-0000-7000-8000-000000000001',
  companies: {
    ALP: '019a4c00-0001-7000-8000-000000000001',
    GSL: '019a4c00-0001-7000-8000-000000000002',
    BRM: '019a4c00-0001-7000-8000-000000000003',
    DAP: '019a4c00-0001-7000-8000-000000000004',
  },
  plants: {
    birchwood: '019a4c00-0002-7000-8000-000000000001',
    driftwood: '019a4c00-0002-7000-8000-000000000002',
    ashwood: '019a4c00-0002-7000-8000-000000000003',
    cedarwood: '019a4c00-0002-7000-8000-000000000004',
  },
  users: {
    rahul: '019a4c00-0003-7000-8000-000000000001',
    pooja: '019a4c00-0003-7000-8000-000000000002',
    anil: '019a4c00-0003-7000-8000-000000000003',
    rohit: '019a4c00-0003-7000-8000-000000000004',
    sameer: '019a4c00-0003-7000-8000-000000000005',
    manav: '019a4c00-0003-7000-8000-000000000006',
    dinesh: '019a4c00-0003-7000-8000-000000000007',
    kavya: '019a4c00-0003-7000-8000-000000000008',
  },
} as const;

export interface SampleCompany {
  id: string;
  code: string;
  name: string;
  gstin: string;
  orderPrefix: string;
}
export interface SamplePlant {
  id: string;
  companyId: string;
  name: string;
  location: string;
}
export interface SampleUser {
  id: string;
  name: string;
  /** The sign-in email, `<first>.<last>@acme.example`. */
  email: string;
  mobile: string;
  role: Role;
  plantIds: string[];
  /** `invited` = has never signed in. */
  status: 'active' | 'invited';
}
export interface SampleWorld {
  ids: typeof ids;
  tenant: { id: string; name: string };
  companies: SampleCompany[];
  plants: SamplePlant[];
  users: SampleUser[];
}

const c = ids.companies;
const p = ids.plants;
const u = ids.users;

export const SAMPLE_WORLD: SampleWorld = {
  ids,
  tenant: { id: ids.tenant, name: 'Acme Group' },
  companies: [
    {
      id: c.ALP,
      code: 'ALP',
      name: 'Alpha Ispat Pvt Ltd',
      gstin: '22AAACA1001A1ZQ',
      orderPrefix: 'SO-ALP',
    },
    {
      id: c.GSL,
      code: 'GSL',
      name: 'Gamma Steels LLP',
      gstin: '22AAAFG1004G1ZC',
      orderPrefix: 'SO-GSL',
    },
    {
      id: c.BRM,
      code: 'BRM',
      name: 'Beta Rolling Mills',
      gstin: '22AAAFB1002B1Z2',
      orderPrefix: 'SO-BRM',
    },
    {
      id: c.DAP,
      code: 'DAP',
      name: 'Delta Alloys Pvt Ltd',
      gstin: '22AAACD1003D1Z7',
      orderPrefix: 'SO-DAP',
    },
  ],
  plants: [
    { id: p.birchwood, companyId: c.ALP, name: 'Birchwood', location: 'Raipur' },
    { id: p.driftwood, companyId: c.GSL, name: 'Driftwood', location: 'Raipur' },
    { id: p.ashwood, companyId: c.BRM, name: 'Ashwood', location: 'Durg' },
    { id: p.cedarwood, companyId: c.DAP, name: 'Cedarwood', location: 'Raipur' },
  ],
  users: [
    {
      id: u.rahul,
      name: 'Rahul Mehta',
      email: 'rahul.mehta@acme.example',
      mobile: '+919100000012',
      role: 'owner',
      plantIds: [],
      status: 'active',
    },
    {
      id: u.pooja,
      name: 'Pooja Kapoor',
      email: 'pooja.kapoor@acme.example',
      mobile: '+919100000013',
      role: 'city_staff',
      plantIds: [],
      status: 'active',
    },
    {
      id: u.anil,
      name: 'Anil Singh',
      email: 'anil.singh@acme.example',
      mobile: '+919100067890',
      role: 'city_staff',
      plantIds: [],
      status: 'active',
    },
    {
      id: u.rohit,
      name: 'Rohit Singh',
      email: 'rohit.singh@acme.example',
      mobile: '+919100000014',
      role: 'supervisor',
      plantIds: [p.birchwood],
      status: 'active',
    },
    {
      id: u.sameer,
      name: 'Sameer Pandey',
      email: 'sameer.pandey@acme.example',
      mobile: '+919100000015',
      role: 'supervisor',
      plantIds: [p.ashwood],
      status: 'active',
    },
    {
      id: u.manav,
      name: 'Manav Iyer',
      email: 'manav.iyer@acme.example',
      mobile: '+919100000016',
      role: 'supervisor',
      plantIds: [p.driftwood],
      status: 'active',
    },
    {
      id: u.dinesh,
      name: 'Dinesh Nair',
      email: 'dinesh.nair@acme.example',
      mobile: '+919100000017',
      role: 'supervisor',
      plantIds: [p.cedarwood],
      status: 'invited',
    },
    {
      id: u.kavya,
      name: 'Kavya Menon',
      email: 'kavya.menon@acme.example',
      mobile: '+919100000018',
      role: 'plant_head',
      plantIds: [p.birchwood],
      status: 'active',
    },
  ],
};

/** The password every sample person has in the mock and the local API seed (development only). */
export const DEV_PASSWORD = 'tonnage-dev-123';

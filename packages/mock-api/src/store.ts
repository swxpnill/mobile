import {
  type SetupStepKey,
  type CloseKind,
  type NotificationKind,
  DEFAULT_TENANT_SETTINGS,
  type Length,
  type OrderType,
  type PartyType,
  type PricingMethod,
  SAMPLE_MASTERS,
  SAMPLE_WORLD,
  type SampleWorld,
  type EarningLine,
  type PaymentMode,
  type SyncEvent,
  type SyncRejectCode,
  type TruckState,
  type Role,
  type TenantSettings,
  type TokenPair,
  type UnitBasis,
  type VehicleRequestChannel,
  DEV_PASSWORD,
} from '@tonnage/shared';
import { randomBytes, bytesToHex } from '@noble/hashes/utils.js';
import { v7 } from 'uuid';
import { type Clock, toIso } from './clock.ts';
import { errorMessage } from './errors.ts';
import type { EmailCodeRec } from './email-codes.ts';
import type { SentEmail } from './email-outbox.ts';
import type { LoginThrottleRec } from './login-throttle.ts';
import { dummyHash, hashOnce } from './password.ts';

/**
 * Bump when the shape of `MockState` changes; older snapshots are discarded for the seed, except
 * the previous version, which `parseSnapshot` migrates.
 */
/**
 * v7 (TON-62): people and person tokens. v8 (TON-65): email + password sign-in (people gain an email
 * and password hash; email codes, login throttle, sent emails). Older snapshots are dropped and the
 * demo re-seeds.
 */
export const SNAPSHOT_VERSION = 8;
export const DEFAULT_STORAGE_KEY = 'tonnage.mockState';
const PERSIST_DEBOUNCE_MS = 250;

export interface StorageAdapter {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
}

// All records are plain JSON data (ISO strings for timestamps) so they snapshot and redact safely.
export interface TenantRec {
  id: string;
  name: string;
  settings: TenantSettings;
  createdAt: string;
  /** IST date of the last aged-orders digest (F5 Ruling 6). */
  lastDigestDate?: string;
  /** The person who created it with sign-up (null for seeded and fixture tenants). */
  createdByPersonId?: string | null;
  /** TON-62 PR 3a: when the owner hid the setup guide (null: shown). */
  setupDismissedAt?: string | null;
  /** Steps the owner skipped (only `partners`, `team`). */
  setupSkipped?: SetupStepKey[];
}
export interface CompanyRec {
  id: string;
  tenantId: string;
  code: string;
  name: string;
  gstin: string | null;
  orderPrefix: string;
  /** One of the 4 unit colour slots; null = automatic (TON-62 PR 3b). */
  colorSlot: number | null;
  active: boolean;
  version: number;
  createdAt: string;
  updatedAt: string;
}
export interface PlantRec {
  id: string;
  tenantId: string;
  companyId: string;
  name: string;
  location: string;
  active: boolean;
  version: number;
  createdAt: string;
  updatedAt: string;
}
export interface UserRec {
  id: string;
  tenantId: string;
  name: string;
  mobile: string;
  /** Normalised email: the invitation's address, or the member's sign-in email; null for phone-era rows. */
  email: string | null;
  role: Role;
  plantIds: string[];
  active: boolean;
  version: number;
  preferences: { unitBasis: UnitBasis };
  invitedAt: string;
  /** Last time this membership was entered (session/tenant, refresh into it); "Last used". */
  lastSeenAt: string | null;
  /** The person this membership belongs to; null while it is a pending invitation. */
  personId: string | null;
  joinedAt: string | null;
  declinedAt: string | null;
  /** The user who sent (or last re-sent) the invitation. */
  invitedBy: string | null;
  createdAt: string;
  updatedAt: string;
}
/** One per account, across every business (TON-62). Email + password since TON-65. */
export interface PersonRec {
  id: string;
  /** A profile field for Call and WhatsApp; not unique, not used to sign in (phone OTP, until Task 14, still reads it). */
  mobile: string;
  name: string | null;
  /** Normalised; null for a person made by phone OTP (phone-era, removed in TON-65 Task 14). */
  email: string | null;
  emailVerifiedAt: string | null;
  passwordHash: string | null;
  passwordChangedAt: string | null;
  /**
   * The mobile was typed by the person (register, profile) and never proven, so it is never identity:
   * phone OTP and phone-era invitations skip this person (TON-65, removed with phone OTP in Task 14).
   */
  mobileUnproven?: boolean;
  createdAt: string;
}
/** A linked sign-in provider (Google, PR 3); unused until then. */
export interface PersonIdentityRec {
  provider: 'google';
  subject: string;
  personId: string;
  email: string;
  createdAt: string;
}
/** One OTP send, kept a day for the send limits. */
export interface OtpSendRec {
  mobile: string;
  deviceId: string | null;
  at: string;
}
/** Per-mobile OTP state (kept for unknown numbers too, so responses never reveal existence). */
export interface OtpRec {
  issuedAt: string | null;
  consumed: boolean;
  failures: number;
  lockedUntil: string | null;
}
/** A person token has `userId: null`; a tenant token names the membership. */
export interface AccessTokenRec {
  personId: string;
  userId: string | null;
  deviceId: string;
  expiresAt: string;
  /** `sync`: accepted only on routes marked `sync` (TON-62 PR 2); absent means full. */
  scope?: 'sync';
}
/** A phone a person signed in on (API `person_devices`): Settings → Security → Signed-in phones. */
export interface PersonDeviceRec {
  id: string;
  personId: string;
  name: string | null;
  createdAt: string;
  lastSeenAt: string;
  revokedAt: string | null;
}
/** Refresh tokens belong to a person on one phone; the business is named at each refresh. */
export interface RefreshTokenRec {
  personId: string;
  deviceId: string;
  expiresAt: string;
  revokedAt: string | null;
  /** Set when this token was exchanged; `successor` is replayed during the grace window. */
  rotatedAt: string | null;
  successor: TokenPair | null;
}
export interface IdempotencyRec {
  route: string;
  status: number;
  body: unknown;
  createdAt: string;
}
export interface ActivityRec {
  id: string;
  tenantId: string;
  entityType: string;
  entityId: string;
  action: string;
  actorId: string;
  meta?: Record<string, unknown>;
  at: string;
}

/** One person's notification (spec §4 `notifications`); `data` is a shared `NotificationContent` payload. */
export interface NotificationRec {
  id: string;
  tenantId: string;
  userId: string;
  kind: NotificationKind;
  data: Record<string, unknown>;
  deepLink: string;
  readAt: string | null;
  createdAt: string;
  /** The order it is about, so hard delete can remove it (§5.3). */
  orderId: string | null;
}
/** Waiting to be pushed (spec §4 `notification_outbox`); drained only after the request committed. */
export interface PushOutboxRec {
  id: string;
  userId: string;
  message: { type: 'alert'; notificationId: string } | { type: 'sync' };
  orderId: string | null;
}
/** A phone that receives this person's pushes (spec §4 `devices.push_token`). */
export interface DeviceRec {
  userId: string;
  deviceId: string;
  token: string;
  updatedAt: string;
}

export interface PartyRec {
  id: string;
  tenantId: string;
  type: PartyType;
  name: string;
  gstin: string | null;
  city: string;
  defaultCommissionPerMt: number | null;
  paymentTermsText: string;
  isSelfTransporter: boolean;
  contacts: {
    id: string;
    name: string;
    roleLabel: string;
    numbers: { id: string; number: string; label: string; whatsapp: boolean }[];
  }[];
  addresses: { id: string; kind: 'bill_to' | 'ship_to'; label: string; address: string; isDefault: boolean }[];
  active: boolean;
  version: number;
  createdAt: string;
  updatedAt: string;
}
export interface ProductRec {
  id: string;
  tenantId: string;
  category: string;
  grade: string;
  sizeLabel: string;
  conversionPerMt: number;
  standardLengths: Length[];
  companyIds: string[];
  active: boolean;
  version: number;
  createdAt: string;
  updatedAt: string;
}
export interface OrderRec {
  id: string;
  tenantId: string;
  number: string;
  type: OrderType;
  customerId: string | null;
  brokerId: string | null;
  /** Broker commission fixed at booking (§5.4); null without a broker. */
  commissionPerMtSnapshot: number | null;
  billToId: string | null;
  shipToId: string | null;
  pricingMethod: PricingMethod;
  basicRate: number | null;
  notify: { customer: boolean; broker: boolean };
  /** How many sub-order suffixes were ever handed out (A = 1); removed ones are not reused. */
  suffixesUsed: number;
  createdBy: string;
  version: number;
  createdAt: string;
  updatedAt: string;
}
export interface SubOrderRec {
  id: string;
  tenantId: string;
  orderId: string;
  companyId: string;
  /** "A", "B" … in the order companies were added; never reused within an order. */
  suffix: string;
  closeKind: CloseKind | null;
  closeReason: string | null;
  closeNote: string | null;
  closedAt: string | null;
  closedBy: string | null;
  version: number;
  createdAt: string;
  updatedAt: string;
}
export interface OrderLineRec {
  id: string;
  tenantId: string;
  subOrderId: string;
  productId: string;
  length: Length;
  orderedKg: number;
  basicRateSnapshot: number | null;
  conversionSnapshot: number;
  rate: number;
  rateEdited: boolean;
  overpricePerMt: number;
  closedKg: number;
  version: number;
  createdAt: string;
  updatedAt: string;
}
/** A truck on a sub-order, from assignment to dispatch (§4 Dispatch, §5.2). */
export interface TruckRec {
  id: string;
  tenantId: string;
  orderId: string;
  subOrderId: string;
  plantId: string;
  vehicleNo: string;
  transporterId: string | null;
  driverName: string;
  driverPhone: string;
  lrNo: string | null;
  state: TruckState;
  /** Current (non-superseded) tare; the weighments keep every reading. */
  tareKg: number | null;
  grossKg: number | null;
  plan: { orderLineId: string; plannedKg: number }[];
  /** Net per line, set at dispatch; sums exactly to gross − tare. */
  allocations: { orderLineId: string; netKg: number }[];
  loadingSlipNo: string | null;
  assignedAt: string;
  assignedBy: string;
  atGateAt: string | null;
  /** Business time (the weighment's offset-corrected `capturedAt`), like `dispatchedAt`. */
  tareAt: string | null;
  /** Device that recorded the current tare: it may correct it; another device conflicts. */
  tareDeviceId: string | null;
  /** Business time the weights were saved (TON-57: then awaiting the office's approval). */
  weighedAt: string | null;
  /** The approval (TON-57): the dispatch. */
  dispatchedAt: string | null;
  cancelledAt: string | null;
  cancelledBy: string | null;
  cancelReason: string | null;
  version: number;
  createdAt: string;
  updatedAt: string;
}
/** One weighbridge reading; a correction supersedes the old row instead of editing it. */
export interface WeighmentRec {
  id: string;
  tenantId: string;
  truckId: string;
  kind: 'tare' | 'gross';
  kg: number;
  enteredBy: string;
  deviceId: string;
  clientEventId: string;
  capturedAtDevice: string;
  /** `capturedAtDevice` corrected by the device clock offset: business time (§6.6). */
  capturedAt: string;
  receivedAt: string;
  clockSkewFlag: boolean;
  supersededBy: string | null;
}
/** A refused sync event, kept so no weight is ever lost (§6.5 Needs attention). */
export interface RejectionRec {
  id: string;
  tenantId: string;
  clientEventId: string;
  truckId: string;
  userId: string;
  deviceId: string;
  /** The sending phone's clock offset (server − device), so a restore keeps the event's business time. Absent in older snapshots: 0. */
  offsetMs?: number;
  event: SyncEvent;
  code: SyncRejectCode;
  serverState: TruckState;
  status: 'open' | 'restored' | 'dismissed';
  createdAt: string;
  resolvedBy: string | null;
  resolvedAt: string | null;
  resolutionNote: string | null;
}
/** A truck purged by an order hard delete, so a phone's cursor pull can drop its task. No PII. */
export interface TruckTombstoneRec {
  truckId: string;
  tenantId: string;
  plantId: string;
  removedAt: string;
  /** Why the truck left the phone: `deleted` = purged by an order hard delete (the owner erased it on purpose). Snapshots saved before it was kept read as `deleted` (hard delete was the only writer). */
  reason: 'gone' | 'deleted';
}
/**
 * A sync event already seen: what de-duplication needs and nothing else. A rejected one keeps its
 * code and generic message (never names, phones or weights), so a replay is refused again the same
 * way instead of reading `duplicate`.
 */
export type AppliedEventRec =
  | { truckId: string; status: 'accepted' }
  | { truckId: string; status: 'rejected'; code: SyncRejectCode; message: string };
/**
 * Append-only broker ledger (§5.4): earnings positive, a payment `-(paid + tds)`, a reversal the
 * exact negation of the row it reverses. A payment has no truck and an empty breakdown.
 */
export interface BrokerLedgerRec {
  id: string;
  tenantId: string;
  brokerId: string;
  kind: 'earning' | 'payment' | 'reversal';
  truckId: string | null;
  amountRupees: number;
  /** An earning's lines (a reversal's carry negated kg); empty on a payment. */
  breakdown: EarningLine[];
  reversesId: string | null;
  createdAt: string;
  createdBy: string;
  mode: PaymentMode | null;
  utr: string | null;
  tdsRupees: number | null;
  paidRupees: number | null;
  /** IST date `YYYY-MM-DD` a payment counts on. */
  paidOn: string | null;
  /** A reversal's reason. */
  note: string | null;
}
export interface DraftRec {
  id: string;
  tenantId: string;
  createdBy: string;
  payload: Record<string, unknown>;
  version: number;
  createdAt: string;
  updatedAt: string;
}
/** A request to the order's broker or customer to send a vehicle (Request vehicle, Ruling 9). */
export interface VehicleRequestRec {
  id: string;
  tenantId: string;
  orderId: string;
  partyId: string;
  partyName: string;
  contactName: string;
  number: string;
  channel: VehicleRequestChannel;
  lines: { orderLineId: string; subOrderId: string; kg: number }[];
  totalKg: number;
  requestedAt: string;
  requestedBy: string;
}
/** Row-locked counter in B2 (number_series); keyed per tenant, series and financial year. */
export interface NumberSeriesRec {
  tenantId: string;
  key: string;
  fy: string;
  next: number;
}

export interface MockState {
  schemaVersion: number;
  tenants: TenantRec[];
  companies: CompanyRec[];
  plants: PlantRec[];
  users: UserRec[];
  people: PersonRec[];
  otpSends: OtpSendRec[];
  otp: Record<string, OtpRec>;
  /** TON-65: one live code per (email, purpose), hashed with `codeSecret`. */
  emailCodes: EmailCodeRec[];
  /** Last send per `${purpose}:${email}`, for the 30 s window (kept for unknown emails too). */
  emailSendAt: Record<string, string>;
  loginThrottle: Record<string, LoginThrottleRec>;
  personIdentities: PersonIdentityRec[];
  /** Emails the mock "sent" (newest last, capped); Demo tools read the latest code. */
  emailOutbox: SentEmail[];
  /** Keys the code hashes; random per state (a mock stand-in for the API's `CODE_SECRET`). */
  codeSecret: string;
  personDevices: PersonDeviceRec[];
  accessTokens: Record<string, AccessTokenRec>;
  refreshTokens: Record<string, RefreshTokenRec>;
  /** Keyed by `${userId}:${idempotencyKey}`. */
  idempotency: Record<string, IdempotencyRec>;
  activity: ActivityRec[];
  parties: PartyRec[];
  products: ProductRec[];
  orders: OrderRec[];
  subOrders: SubOrderRec[];
  orderLines: OrderLineRec[];
  trucks: TruckRec[];
  weighments: WeighmentRec[];
  rejections: RejectionRec[];
  brokerLedger: BrokerLedgerRec[];
  /** Every sync event seen, by `clientEventId`: its truck and outcome (a refusal's code and message), so a replay gets the same answer and hard delete can purge it. */
  appliedEvents: Record<string, AppliedEventRec>;
  truckTombstones: TruckTombstoneRec[];
  drafts: DraftRec[];
  numberSeries: NumberSeriesRec[];
  notifications: NotificationRec[];
  pushOutbox: PushOutboxRec[];
  devices: DeviceRec[];
  vehicleRequests: VehicleRequestRec[];
}

export function emptyState(): MockState {
  return {
    schemaVersion: SNAPSHOT_VERSION,
    tenants: [],
    companies: [],
    plants: [],
    users: [],
    people: [],
    otpSends: [],
    otp: {},
    emailCodes: [],
    emailSendAt: {},
    loginThrottle: {},
    personIdentities: [],
    emailOutbox: [],
    codeSecret: bytesToHex(randomBytes(32)),
    personDevices: [],
    accessTokens: {},
    refreshTokens: {},
    idempotency: {},
    activity: [],
    parties: [],
    products: [],
    orders: [],
    subOrders: [],
    orderLines: [],
    trucks: [],
    weighments: [],
    rejections: [],
    brokerLedger: [],
    appliedEvents: {},
    truckTombstones: [],
    drafts: [],
    numberSeries: [],
    notifications: [],
    pushOutbox: [],
    devices: [],
    vehicleRequests: [],
  };
}

/** The org layer and masters a fresh state is built from. */
export interface SeedFixtures {
  world: SampleWorld;
  masters: typeof SAMPLE_MASTERS;
}

/**
 * Fresh state from the sample world (deep-copied; the fixture is never mutated). Tests use the
 * neutral `SAMPLE_WORLD`; the app may pass a renamed copy (same ids, other names).
 */
export function seedState(clock: Clock, fixtures: SeedFixtures = { world: SAMPLE_WORLD, masters: SAMPLE_MASTERS }): MockState {
  const now = toIso(clock.now());
  const w = fixtures.world;
  const tenantId = w.tenant.id;
  dummyHash(); // warm the unknown-email login hash beside the dev password's, so the first such login is not slower
  const s = emptyState();
  s.tenants.push({
    id: tenantId,
    name: w.tenant.name,
    settings: { ...DEFAULT_TENANT_SETTINGS },
    createdAt: now,
  });
  for (const c of w.companies) {
    s.companies.push({ ...c, tenantId, colorSlot: null, active: true, version: 1, createdAt: now, updatedAt: now });
  }
  for (const p of w.plants) {
    s.plants.push({ ...p, tenantId, active: true, version: 1, createdAt: now, updatedAt: now });
  }
  for (const u of w.users) {
    const joined = u.status !== 'invited';
    const personId = joined
      ? ensurePerson(s, u.mobile, u.name, now, {
          email: u.email,
          verified: true,
          passwordHash: hashOnce(DEV_PASSWORD),
        }).id
      : null;
    s.users.push({
      id: u.id,
      tenantId,
      name: u.name,
      mobile: u.mobile,
      // The seeded invitation is phone-era (no email), so it still matches by mobile.
      email: joined ? u.email : null,
      role: u.role,
      plantIds: [...u.plantIds],
      active: true,
      version: 1,
      preferences: { unitBasis: 'mt' },
      invitedAt: now,
      lastSeenAt: joined ? now : null,
      personId,
      joinedAt: joined ? now : null,
      declinedAt: null,
      invitedBy: joined ? null : w.ids.users.rahul,
      createdAt: now,
      updatedAt: now,
    });
  }
  seedMasters(s, tenantId, now, fixtures);
  return s;
}

function seedMasters(s: MockState, tenantId: string, now: string, { world, masters }: SeedFixtures): void {
  const companyIdByCode = new Map(world.companies.map((c) => [c.code, c.id]));
  const stamp = { tenantId, active: true, version: 1, createdAt: now, updatedAt: now };
  for (const p of masters.parties) {
    s.parties.push({
      ...stamp,
      ...p,
      contacts: p.contacts.map((c) => ({ ...c, numbers: c.numbers.map((n) => ({ ...n })) })),
      addresses: p.addresses.map((a) => ({ ...a })),
    });
  }
  for (const { companyCodes, ...p } of masters.products) {
    s.products.push({
      ...stamp,
      ...p,
      standardLengths: p.standardLengths.map((l) => ({ ...l })),
      companyIds: companyCodes.map((code) => {
        const id = companyIdByCode.get(code);
        if (!id) throw new Error(`unknown company code in sample products: ${code}`);
        return id;
      }),
    });
  }
}

/**
 * The person for a mobile, created (with `name`) when there is none yet. Phone-era lookup (phone OTP,
 * invitations by mobile), removed in TON-65 Task 14. `account` gives a new person an email, a
 * verified mark and a password hash (seed, fixtures); a found person is returned as is.
 */
export function ensurePerson(
  s: MockState,
  mobile: string,
  name: string | null,
  now: string,
  account?: { email: string; verified: boolean; passwordHash: string | null },
): PersonRec {
  const found = s.people.find((p) => p.mobile === mobile && !p.mobileUnproven);
  if (found) return found;
  const rec: PersonRec = {
    id: v7(),
    mobile,
    name,
    email: account?.email ?? null,
    emailVerifiedAt: account?.verified ? now : null,
    passwordHash: account?.passwordHash ?? null,
    passwordChangedAt: account?.passwordHash ? now : null,
    createdAt: now,
  };
  s.people.push(rec);
  return rec;
}

/** The person with this (normalised) email, or undefined. */
export function personByEmail(s: MockState, email: string): PersonRec | undefined {
  return s.people.find((p) => p.email === email);
}

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

function devicesFromTokens(tokens: Record<string, unknown>): PersonDeviceRec[] {
  const byKey = new Map<string, PersonDeviceRec>();
  for (const t of Object.values(tokens)) {
    if (!isObj(t) || typeof t.personId !== 'string' || typeof t.deviceId !== 'string') continue;
    const key = `${t.personId} ${t.deviceId}`;
    const live = t.revokedAt === null;
    const at = typeof t.expiresAt === 'string' ? t.expiresAt : new Date(0).toISOString();
    const found = byKey.get(key);
    if (found) {
      if (live) found.revokedAt = null;
      continue;
    }
    byKey.set(key, {
      id: t.deviceId,
      personId: t.personId,
      name: null,
      createdAt: at,
      lastSeenAt: at,
      revokedAt: live ? null : typeof t.revokedAt === 'string' ? t.revokedAt : at,
    });
  }
  return [...byKey.values()];
}

/** Parses a stored snapshot; returns null for anything malformed or from another schema version. */
export function parseSnapshot(raw: string | null): MockState | null {
  if (raw === null) return null;
  let v: unknown;
  try {
    v = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isObj(v)) return null;
  if (v.schemaVersion !== SNAPSHOT_VERSION) return null;
  // Added within v4: a snapshot saved before it has none yet.
  v.truckTombstones ??= [];
  // Added within v5 (F5): older snapshots start with none.
  v.notifications ??= [];
  v.pushOutbox ??= [];
  v.devices ??= [];
  // TON-62 PR 2: signed-in phones, built from the refresh tokens of a snapshot saved before them.
  if (!Array.isArray(v.personDevices) && isObj(v.refreshTokens)) v.personDevices = devicesFromTokens(v.refreshTokens);
  for (const g of v.truckTombstones as Record<string, unknown>[]) if (isObj(g)) g.reason ??= 'deleted';
  // TON-62 PR 3b: companies saved before colours could be chosen are automatic.
  if (Array.isArray(v.companies)) for (const c of v.companies as unknown[]) if (isObj(c)) c.colorSlot ??= null;
  // TON-57 (approval): trucks saved before it were weighed and dispatched in the same instant.
  if (Array.isArray(v.trucks)) for (const t of v.trucks as unknown[]) if (isObj(t)) t.weighedAt ??= t.dispatchedAt ?? null;
  const arrays = [
    'tenants',
    'companies',
    'plants',
    'users',
    'people',
    'otpSends',
    'emailCodes',
    'personIdentities',
    'emailOutbox',
    'activity',
    'parties',
    'products',
    'orders',
    'subOrders',
    'orderLines',
    'trucks',
    'weighments',
    'rejections',
    'brokerLedger',
    'truckTombstones',
    'drafts',
    'numberSeries',
    'notifications',
    'pushOutbox',
    'devices',
    'personDevices',
    'vehicleRequests',
  ] as const;
  const maps = ['otp', 'emailSendAt', 'loginThrottle', 'accessTokens', 'refreshTokens', 'idempotency', 'appliedEvents'] as const;
  if (!arrays.every((k) => Array.isArray(v[k])) || !maps.every((k) => isObj(v[k]))) return null;
  if (typeof v.codeSecret !== 'string') return null;
  const users = v.users as unknown[];
  if (!users.every((u) => isObj(u) && typeof u.id === 'string' && Array.isArray(u.plantIds)))
    return null;
  backfillRefusalCodes(v.appliedEvents as Record<string, unknown>, v.rejections as unknown[]);
  return v as unknown as MockState;
}

/**
 * Refusals saved before `appliedEvents` kept a code have none, so a replay would answer without
 * one (the phone refuses that body and its outbox retries forever). Give each the code of its
 * rejection row, else INVALID_STATE, with the generic message.
 */
function backfillRefusalCodes(applied: Record<string, unknown>, rejections: unknown[]): void {
  const codeOf = new Map<unknown, unknown>();
  for (const r of rejections) if (isObj(r)) codeOf.set(r.clientEventId, r.code);
  for (const [eventId, rec] of Object.entries(applied)) {
    if (!isObj(rec) || rec.status !== 'rejected' || typeof rec.code === 'string') continue;
    const found = codeOf.get(eventId);
    const code = (typeof found === 'string' ? found : 'INVALID_STATE') as SyncRejectCode;
    rec.code = code;
    rec.message = errorMessage(code);
  }
}

export function createMemoryStorage(initial: Record<string, string> = {}): StorageAdapter {
  const data = new Map(Object.entries(initial));
  return {
    getItem: (key) => Promise.resolve(data.get(key) ?? null),
    setItem: (key, value) => {
      data.set(key, value);
      return Promise.resolve();
    },
  };
}

export interface Store {
  /** Current state; replaced wholesale by `reset()`. */
  readonly state: MockState;
  /** Debounced snapshot write (250 ms). */
  schedulePersist(): void;
  /** Immediate snapshot write; cancels a pending debounced one. */
  persistNow(): Promise<void>;
  /** Restore the seed (clears sessions, OTP state and idempotency keys) and persist it. */
  reset(): Promise<void>;
}

export async function createStore(opts: {
  storage: StorageAdapter;
  storageKey: string;
  clock: Clock;
  /** Builds a fresh state (initial load without a snapshot, and Reset). Default: `seedState`. */
  seed?: (clock: Clock) => MockState;
}): Promise<Store> {
  const { storage, storageKey, clock } = opts;
  const seed = opts.seed ?? seedState;
  let raw: string | null = null;
  try {
    raw = await storage.getItem(storageKey);
  } catch {
    raw = null;
  }
  let state = parseSnapshot(raw) ?? seed(clock);
  let timer: ReturnType<typeof setTimeout> | null = null;

  const write = async () => {
    try {
      await storage.setItem(storageKey, JSON.stringify(state));
    } catch {
      // Persistence is best effort for demo data; the in-memory state stays authoritative.
    }
  };
  const cancel = () => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
  };

  return {
    get state() {
      return state;
    },
    schedulePersist() {
      cancel();
      timer = setTimeout(() => {
        timer = null;
        void write();
      }, PERSIST_DEBOUNCE_MS);
    },
    async persistNow() {
      cancel();
      await write();
    },
    async reset() {
      state = seed(clock);
      cancel();
      await write();
    },
  };
}

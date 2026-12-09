import { afterAll, beforeAll, beforeEach, expect } from 'vitest';
import type { z } from 'zod';
import {
  type ApiErrorBody,
  type ErrorCode,
  type HttpMethod,
  MONEY_KEYS,
  DEV_PASSWORD,
  SAMPLE_WORLD,
  type TenantAccess,
  type TokenPair,
  type VerifyResponse,
  type Transport,
  type TransportResponse,
  apiErrorBodySchema,
  registerResponseSchema,
  tenantAccessSchema,
  verifyResponseSchema,
} from '@tonnage/shared';

/** Test-only hooks a target must offer so the suite can set up cross-tenant cases. */
export interface ContractFixtures {
  /**
   * A second tenant: one owner (a joined member who has not signed in yet), one company `TNT`, one plant. `ownerMobile` is
   * normalised (`+91…`), not used by `SAMPLE_WORLD`, and unique across calls until `reset()`. `ownerEmail` is
   * `owner-<n>@tenant.example`, unique across calls until `reset()`; the owner's email is verified and the password
   * is `DEV_PASSWORD`. (Optional in the type only until the mock and the API return it; read it with `ownerEmailOf`.)
   */
  createTenant(
    name: string,
  ): Promise<{ tenantId: string; ownerMobile: string; ownerEmail?: string; companyId: string; plantId: string }>;
  /**
   * A truck in any state on an existing sub-order, until F3 adds the real assign/weigh flow.
   * Weighed (awaiting approval) and dispatched trucks carry net allocations, which may include a
   * line of the sub-order that is not on the plan (the supervisor added it at GROSS); others carry
   * only a plan. B2 inserts it with SQL.
   */
  addTruck(input: {
    subOrderId: string;
    state: 'assigned' | 'at_gate' | 'loading' | 'weighed' | 'dispatched' | 'cancelled';
    vehicleNo: string;
    transporterId?: string | null;
    tareKg?: number;
    plan: { orderLineId: string; plannedKg: number }[];
    allocations?: { orderLineId: string; netKg: number }[];
  }): Promise<{ truckId: string }>;
}

/**
 * Anything that serves the API contract: the in-process mock today, Fastify + Postgres in B1.
 *
 * Target requirements:
 * - `clock` drives every time rule (token expiry, OTP expiry and lockout, refresh grace,
 *   idempotency retention). Windows are half-open: a 30 s window is over at exactly 30 000 ms.
 * - Rate limiting is off: the suite sends far more auth requests than a real client.
 * - Response header names are lower-case; a 204 has no body (`null` or `undefined`).
 * - `reset()` returns to `SAMPLE_WORLD` with no sessions, challenges, lockouts or idempotency keys.
 */
export interface ContractTarget {
  transport: Transport;
  reset(): Promise<void>;
  /** The target's time source: read it, and move it (also backwards, to restore a case's start). */
  clock: { now(): number; advance(ms: number): void };
  fixtures: ContractFixtures;
  capabilities: {
    /** The target really runs requests concurrently (the mock serialises them). */
    concurrency: boolean;
    /**
     * The target writes notifications (the mock; the API from B4). Cases that read
     * `/v1/notifications` to check who was told skip themselves without it.
     */
    notifications: boolean;
  };
  /** Releases the target (server, DB pool). Called once after each suite. */
  close?(): Promise<void>;
}

export type TargetFactory = () => Promise<ContractTarget>;

export const SECOND = 1000;
export const MINUTE = 60 * SECOND;
export const DAY = 24 * 60 * MINUTE;

export const DEVICE_A = '019a4c00-00ff-7000-8000-00000000000a';
export const DEVICE_B = '019a4c00-00ff-7000-8000-00000000000b';
/** A well-formed id that exists nowhere. */
export const RANDOM_ID = '019a4c00-0fff-7000-8000-000000000999';
export const DEV_CODE = '123456';
/** The fixed email code of dev and test targets (the API's `DEV_EMAIL_CODE`). */
export const DEV_EMAIL_CODE = '123456';
export { DEV_PASSWORD };

const { ids } = SAMPLE_WORLD;
export const COMPANY = ids.companies;
export const PLANT = ids.plants;

function person(id: string) {
  const u = SAMPLE_WORLD.users.find((x) => x.id === id);
  if (!u) throw new Error(`SAMPLE_WORLD has no user ${id}`);
  return u;
}
/** The canvas cast, by first name. */
export const PEOPLE = {
  rahul: person(ids.users.rahul), // owner
  pooja: person(ids.users.pooja), // city staff
  anil: person(ids.users.anil), // city staff
  rohit: person(ids.users.rohit), // supervisor · Birchwood
  sameer: person(ids.users.sameer), // supervisor · Ashwood
  dinesh: person(ids.users.dinesh), // supervisor · Cedarwood, invited (never signed in)
  kavya: person(ids.users.kavya), // plant head · Birchwood
};

/**
 * Declares the per-suite target: built once, reset before every test, so tests never depend on
 * each other's data.
 */
export function useTarget(factory: TargetFactory): () => ContractTarget {
  let target: ContractTarget | undefined;
  beforeAll(async () => {
    target = await factory();
  });
  beforeEach(async () => {
    await target?.reset();
  });
  afterAll(async () => {
    await target?.close?.();
    target = undefined;
  });
  return () => {
    if (!target) throw new Error('contract target not ready');
    return target;
  };
}

let keySeq = 0;
/** A fresh `Idempotency-Key`. */
export function newKey(): string {
  keySeq += 1;
  return `contract-${Date.now().toString(36)}-${keySeq}`;
}

export function call(
  t: ContractTarget,
  method: HttpMethod,
  path: string,
  opts: { token?: string; body?: unknown; idempotencyKey?: string } = {},
): Promise<TransportResponse> {
  const headers: Record<string, string> = {};
  if (opts.token) headers.authorization = `Bearer ${opts.token}`;
  if (opts.idempotencyKey) headers['idempotency-key'] = opts.idempotencyKey;
  if (opts.body !== undefined) headers['content-type'] = 'application/json';
  return t.transport.request({ method, path, headers, body: opts.body });
}

/**
 * Parses `value` with `schema` and fails if parsing changed it — so an extra key (a leaked field,
 * a renamed one) is caught, not silently stripped.
 */
export function parseExact<S extends z.ZodType>(schema: S, value: unknown): z.output<S> {
  const parsed = schema.parse(value);
  expect(parsed, 'response has keys the schema does not declare').toEqual(value);
  return parsed;
}

/** Asserts a success status and an exactly-matching body; returns the typed body. */
export function expectOk<S extends z.ZodType>(
  res: TransportResponse,
  schema: S,
  status = 200,
): z.output<S> {
  expect(res.status, `expected ${status}, body: ${JSON.stringify(res.body)}`).toBe(status);
  return parseExact(schema, res.body);
}

/**
 * Two responses a client cannot tell apart: same status and body. Headers are not compared —
 * `date`, request ids and rate-limit counters legitimately differ between any two responses.
 */
export function expectSameResponse(a: TransportResponse, b: TransportResponse): void {
  expect({ status: a.status, body: a.body }).toEqual({ status: b.status, body: b.body });
}

/** Asserts an error status, the `{ code, message, details? }` shape and the code. */
export function expectError(res: TransportResponse, status: number, code: ErrorCode): ApiErrorBody {
  expect(
    { status: res.status, code: (res.body as { code?: unknown } | null)?.code },
    `body: ${JSON.stringify(res.body)}`,
  ).toEqual({ status, code });
  return parseExact(apiErrorBodySchema, res.body);
}

/** The sign-in email of a `createTenant` owner. */
export function ownerEmailOf(tenant: { ownerEmail?: string }): string {
  if (!tenant.ownerEmail) throw new Error('fixtures.createTenant returned no ownerEmail');
  return tenant.ownerEmail;
}

/**
 * Email + password sign-in on a phone: `POST /v1/auth/login`. Returns the person token pair and the
 * session (no business chosen yet). Sample people and `createTenant` owners use `DEV_PASSWORD`.
 */
export async function personSignIn(
  t: ContractTarget,
  email: string,
  deviceId: string = DEVICE_A,
  password: string = DEV_PASSWORD,
): Promise<VerifyResponse> {
  const res = await call(t, 'POST', '/v1/auth/login', { body: { email, password, deviceId } });
  return expectOk(res, verifyResponseSchema);
}

/**
 * Creates an account the way the app does: register, then verify the emailed code (the fixed dev
 * code). Returns the person token pair and the session (new people have no businesses yet).
 */
export async function registerAndVerify(
  t: ContractTarget,
  who: { name: string; email: string; mobile: string; password: string },
  deviceId: string = DEVICE_A,
): Promise<VerifyResponse> {
  const reg = await call(t, 'POST', '/v1/auth/register', { body: { ...who, deviceId } });
  expectOk(reg, registerResponseSchema, 201);
  const res = await call(t, 'POST', '/v1/auth/verify-email', {
    body: { email: who.email, code: DEV_EMAIL_CODE, deviceId },
  });
  return expectOk(res, verifyResponseSchema);
}

/**
 * The phone OTP flow: request-code, then verify with the dev code. If the number asked for a code
 * under 30 s ago, waits out the resend window on the target clock first. Still used by cases about
 * the phone routes and by people who exist only by mobile (invitees); Task 14 removes it with the
 * routes.
 */
export async function personSignInByPhone(
  t: ContractTarget,
  mobile: string,
  deviceId: string = DEVICE_A,
): Promise<VerifyResponse> {
  let req = await call(t, 'POST', '/v1/auth/request-code', { body: { mobile } });
  if (req.status === 429 && (req.body as { code?: string }).code === 'OTP_RESEND_TOO_SOON') {
    t.clock.advance(30 * SECOND);
    req = await call(t, 'POST', '/v1/auth/request-code', { body: { mobile } });
  }
  expect(req.status, `request-code for ${mobile}: ${JSON.stringify(req.body)}`).toBe(200);
  const res = await call(t, 'POST', '/v1/auth/verify', { body: { mobile, code: DEV_CODE, deviceId } });
  return expectOk(res, verifyResponseSchema);
}

/** Exchanges a person (or tenant) access token for an access token into `tenantId`. */
export async function pickTenant(t: ContractTarget, access: string, tenantId: string): Promise<TenantAccess> {
  return expectOk(
    await call(t, 'POST', '/v1/session/tenant', { token: access, body: { tenantId } }),
    tenantAccessSchema,
  );
}

/**
 * Enters a business with a signed-in person: `tenantId`, or the person's only business. A person
 * with no business and exactly one pending invitation joins it first (what an invited person does
 * on 50). The pair's access token is for that business; its refresh token is the person's.
 */
async function enterBusiness(t: ContractTarget, v: VerifyResponse, who: string, tenantId?: string): Promise<TokenPair> {
  const { tenants, invitations } = v.session;
  if (!tenantId && tenants.length === 0 && invitations.length === 1) {
    const joined = await call(t, 'POST', `/v1/invitations/${invitations[0]!.id}/accept`, { token: v.accessToken });
    return { ...expectOk(joined, tenantAccessSchema), refreshToken: v.refreshToken };
  }
  const chosen = tenantId ?? (tenants.length === 1 ? tenants[0]!.tenantId : undefined);
  if (!chosen) throw new Error(`${who} has ${v.session.tenants.length} businesses; name one`);
  const access = await pickTenant(t, v.accessToken, chosen);
  return { ...access, refreshToken: v.refreshToken };
}

/** Signs in by email and password and enters a business (see `enterBusiness`). */
export async function signIn(
  t: ContractTarget,
  email: string,
  deviceId: string = DEVICE_A,
  tenantId?: string,
): Promise<TokenPair> {
  return enterBusiness(t, await personSignIn(t, email, deviceId), email, tenantId);
}

/** Like `signIn`, through the phone OTP routes. */
export async function signInByPhone(
  t: ContractTarget,
  mobile: string,
  deviceId: string = DEVICE_A,
  tenantId?: string,
): Promise<TokenPair> {
  return enterBusiness(t, await personSignInByPhone(t, mobile, deviceId), mobile, tenantId);
}

/** Access token for a sample-world person (or a `createTenant` owner), in their only business. */
export async function tokenFor(t: ContractTarget, who: { email: string }): Promise<string> {
  return (await signIn(t, who.email)).accessToken;
}

/** Like `tokenFor`, through the phone OTP routes (people who exist only by mobile, such as an invited second owner). */
export async function tokenForByPhone(t: ContractTarget, who: { mobile: string }): Promise<string> {
  return (await signInByPhone(t, who.mobile)).accessToken;
}

/** Every key anywhere in a JSON value. */
export function keysDeep(v: unknown, out = new Set<string>()): Set<string> {
  if (Array.isArray(v)) v.forEach((x) => keysDeep(x, out));
  else if (v && typeof v === 'object') {
    for (const [k, x] of Object.entries(v)) {
      out.add(k);
      keysDeep(x, out);
    }
  }
  return out;
}

/** Money keys found anywhere in a response; must be empty for plant roles. */
export const moneyKeysIn = (v: unknown) => [...keysDeep(v)].filter((k) => MONEY_KEYS.has(k));

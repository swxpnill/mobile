import {
  createTenantResponseSchema,
  tenantAccessSchema,
  userSchema,
  verifyResponseSchema,
} from '@tonnage/shared';
import { v7 as uuidv7 } from 'uuid';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildTestApp, closeTestApps, TEST_NOW, type TestApp } from './helpers.ts';
import { waitForLockWaiters, withLockHolder } from './support/lockWait.ts';

afterEach(closeTestApps);

const PASSWORD = 'Quartz-Meadow-482';
const DEVICE_OWNER = '019a4c00-0000-7000-8000-00000000e001';
const DEVICE_MIRA = '019a4c00-0000-7000-8000-00000000e002';

let t: TestApp;
beforeEach(async () => {
  // A real pool: the accept and the profile change run on connections of their own.
  t = await buildTestApp();
  await t.reset();
});

const post = (url: string, payload: object, token?: string, idempotent = false) =>
  t.app.inject({
    method: 'POST',
    url,
    payload,
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(idempotent ? { 'idempotency-key': uuidv7() } : {}),
    },
  });

/** Registers and verifies an email person on a phone; the person token. */
async function emailPerson(name: string, email: string, mobile: string, deviceId: string) {
  const reg = await post('/v1/auth/register', {
    name,
    email,
    mobile,
    password: PASSWORD,
    deviceId,
  });
  expect(reg.statusCode, reg.body).toBe(201);
  const v = await post('/v1/auth/verify-email', { email, code: '123456', deviceId });
  expect(v.statusCode, v.body).toBe(200);
  return verifyResponseSchema.parse(v.json());
}

const patchPerson = (payload: object, token: string) =>
  t.app.inject({
    method: 'PATCH',
    url: '/v1/me/person',
    payload,
    headers: { authorization: `Bearer ${token}` },
  });

/** An owner's business with an email invitation to Mira, and Mira registered and verified (not yet joined). */
async function invitedMira() {
  const owner = await emailPerson('Rahul Mehta', 'rahul@acme.example', '9100000012', DEVICE_OWNER);
  const biz = await post(
    '/v1/tenants',
    { personName: 'Rahul Mehta', tenantName: 'Acme Group' },
    owner.accessToken,
  );
  expect(biz.statusCode, biz.body).toBe(201);
  const ownerToken = createTenantResponseSchema.parse(biz.json()).accessToken;
  const inv = await post(
    '/v1/users',
    {
      name: 'Mira Das',
      email: 'mira@x.example',
      mobile: '9100000091',
      role: 'city_staff',
      plantIds: [],
    },
    ownerToken,
    true,
  );
  expect(inv.statusCode, inv.body).toBe(201);
  const invitation = userSchema.parse(inv.json());
  const mira = await emailPerson('Mira Das', 'mira@x.example', '9800000001', DEVICE_MIRA);
  return { invitation, mira };
}

describe('accepting an invitation (spec 5.1: the contact number comes from the profile)', () => {
  it('a profile change that commits while the accept runs ends on the membership, not the number read before', async () => {
    const { invitation, mira } = await invitedMira();
    const NEW = '+919800000002';

    // The profile change is in flight (its transaction holds the person's row) when the accept arrives.
    const accepted = await withLockHolder(t.ownerDb, async (holder, track) => {
      await holder.query('select auth_set_person_mobile($1, $2, $3)', [
        mira.session.person.id,
        NEW,
        new Date(TEST_NOW),
      ]);
      const accept = track(post(`/v1/invitations/${invitation.id}/accept`, {}, mira.accessToken));
      // Either the accept queues behind the profile change (correct) or it finishes on the number it
      // read before (the bug); both outcomes are let through, and the result below decides.
      await Promise.race([
        accept,
        waitForLockWaiters(t.ownerDb, 1, { timeoutMs: 5_000 }).catch(() => undefined),
      ]);
      await holder.query('commit');
      return accept;
    });
    expect(accepted.statusCode, accepted.body).toBe(200);
    tenantAccessSchema.parse(accepted.json());

    const row = await t.ownerDb.$client.query<{ mobile: string; person_id: string }>(
      'select mobile, person_id from users where id = $1',
      [invitation.id],
    );
    expect(row.rows).toEqual([{ mobile: NEW, person_id: mira.session.person.id }]);
  });

  it('a profile change that arrives while the accept holds the person waits, then copies its number to the new membership too', async () => {
    const { invitation, mira } = await invitedMira();
    const NEW = '+919800000003';

    // The test holds the person's row; the accept queues on it first, the profile change second.
    const [accept, patch] = await withLockHolder(t.ownerDb, async (holder, track) => {
      await holder.query('select 1 from people where id = $1 for update', [mira.session.person.id]);
      const a = track(post(`/v1/invitations/${invitation.id}/accept`, {}, mira.accessToken));
      await waitForLockWaiters(t.ownerDb, 1);
      const p = track(patchPerson({ mobile: NEW }, mira.accessToken));
      await waitForLockWaiters(t.ownerDb, 2);
      await holder.query('commit');
      return Promise.all([a, p]);
    });
    expect(accept.statusCode, accept.body).toBe(200);
    expect(patch.statusCode, patch.body).toBe(200);

    const row = await t.ownerDb.$client.query('select mobile, person_id from users where id = $1', [
      invitation.id,
    ]);
    expect(row.rows).toEqual([{ mobile: NEW, person_id: mira.session.person.id }]);
  });
});

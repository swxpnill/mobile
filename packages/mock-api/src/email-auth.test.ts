import { DEV_PASSWORD, SAMPLE_WORLD } from '@tonnage/shared';
import { describe, expect, it } from 'vitest';
import { createFakeClock } from './clock.ts';
import { createMockApi } from './index.ts';

const DEVICE = '019a4c00-00ff-7000-8000-000000000001';
const rahul = SAMPLE_WORLD.users.find((u) => u.id === SAMPLE_WORLD.ids.users.rahul)!;

async function setup() {
  const clock = createFakeClock(Date.UTC(2026, 11, 1, 4, 30));
  const api = await createMockApi({ clock });
  const post = (path: string, body: unknown, token?: string) =>
    api.transport.request({
      method: 'POST',
      path,
      headers: token ? { authorization: `Bearer ${token}` } : {},
      body,
    });
  return { api, post, clock };
}

describe('email auth (mock extras)', () => {
  it('lastEmail returns the newest code sent to a normalised address, never to a stranger', async () => {
    const { api, post } = await setup();
    expect(api.controls.lastEmail('nobody@x.example')).toBeNull();
    await post('/v1/auth/password/forgot', { email: rahul.email, deviceId: DEVICE });
    expect(api.controls.lastEmail(` ${rahul.email.toUpperCase()} `)).toMatchObject({ kind: 'reset', code: '123456' });
    await post('/v1/auth/password/forgot', { email: 'nobody@x.example', deviceId: DEVICE });
    expect(api.controls.lastEmail('nobody@x.example')).toBeNull();
  });

  it('PATCH /v1/me/person changes the mobile and copies it to the memberships', async () => {
    const { post, api } = await setup();
    const v = (await post('/v1/auth/login', { email: rahul.email, password: DEV_PASSWORD, deviceId: DEVICE })).body as {
      accessToken: string;
    };
    const res = await api.transport.request({
      method: 'PATCH',
      path: '/v1/me/person',
      headers: { authorization: `Bearer ${v.accessToken}`, 'content-type': 'application/json' },
      body: { mobile: '9812345678' },
    });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ mobile: '+919812345678', email: rahul.email });
    const again = (await post('/v1/auth/login', { email: rahul.email, password: DEV_PASSWORD, deviceId: DEVICE })).body as {
      session: { person: { mobile: string } };
    };
    expect(again.session.person.mobile).toBe('+919812345678');
  });
});

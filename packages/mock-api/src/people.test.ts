import { describe, expect, it } from 'vitest';
import { createFakeClock } from './clock.ts';
import { createMockApi } from './index.ts';

const DEVICE = '019a4c00-00ff-7000-8000-000000000001';

describe('people', () => {
  it('an account made by register + verify is the one person every later sign-in finds', async () => {
    const clock = createFakeClock(Date.UTC(2026, 11, 1, 4, 30));
    const api = await createMockApi({ clock });
    const post = (path: string, body: unknown) => api.transport.request({ method: 'POST', path, headers: {}, body });
    const who = { name: 'Meera Kumar', email: 'meera@kumarsteels.example', mobile: '9900000001', password: 'steel-raipur-26' };
    expect((await post('/v1/auth/register', { ...who, deviceId: DEVICE })).status).toBe(201);
    const v = await post('/v1/auth/verify-email', { email: who.email, code: '123456', deviceId: DEVICE });
    expect(v.status).toBe(200);
    const first = (v.body as { session: { person: { id: string } } }).session.person.id;
    clock.advance(31_000);
    const again = await post('/v1/auth/login', { email: ' Meera@KumarSteels.example ', password: who.password, deviceId: DEVICE });
    expect(again.status).toBe(200);
    expect((again.body as { session: { person: { id: string } } }).session.person.id).toBe(first);
  });
});

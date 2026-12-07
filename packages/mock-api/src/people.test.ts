import { describe, expect, it } from 'vitest';
import { createFakeClock } from './clock.ts';
import { createMockApi } from './index.ts';

const DEVICE = '019a4c00-00ff-7000-8000-000000000001';

describe('people', () => {
  it('two verifies of one new number make exactly one person', async () => {
    const clock = createFakeClock(Date.UTC(2026, 11, 1, 4, 30));
    const api = await createMockApi({ clock });
    const verify = async () => {
      const post = (path: string, body: unknown) => api.transport.request({ method: 'POST', path, headers: {}, body });
      expect((await post('/v1/auth/request-code', { mobile: '9900000001' })).status).toBe(200);
      const v = await post('/v1/auth/verify', { mobile: '9900000001', code: '123456', deviceId: DEVICE });
      expect(v.status).toBe(200);
      return (v.body as { session: { person: { id: string } } }).session.person.id;
    };
    const first = await verify();
    clock.advance(31_000);
    expect(await verify()).toBe(first);
  });
});

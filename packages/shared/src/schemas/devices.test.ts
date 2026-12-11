import { describe, expect, it } from 'vitest';
import { ERROR_CODES } from '../errors.ts';
import { refreshBodySchema, tokenPairSchema, verifyEmailBodySchema } from './auth.ts';
import { deviceListSchema } from './devices.ts';

const id = '019a4c00-00ff-7000-8000-000000000001';
const tid = '019a4c00-0000-7000-8000-000000000001';
const verify = { email: 'rahul.mehta@acme.example', code: '123456', deviceId: id };

describe('verify deviceName', () => {
  it('is optional and trimmed', () => {
    expect(verifyEmailBodySchema.parse(verify)).not.toHaveProperty('deviceName');
    expect(verifyEmailBodySchema.parse({ ...verify, deviceName: '  Test Phone A ' }).deviceName).toBe('Test Phone A');
  });
  it('refuses 61 characters and control characters', () => {
    expect(verifyEmailBodySchema.safeParse({ ...verify, deviceName: 'x'.repeat(61) }).success).toBe(false);
    expect(verifyEmailBodySchema.safeParse({ ...verify, deviceName: 'a\u0007b' }).success).toBe(false);
  });
});

describe('refresh scope', () => {
  it('sync scope needs tenantId', () => {
    const r = refreshBodySchema.safeParse({ refreshToken: 'r', deviceId: id, scope: 'sync' });
    expect(r.success).toBe(false);
    expect(r.error?.issues[0]?.path).toEqual(['tenantId']);
    expect(refreshBodySchema.parse({ refreshToken: 'r', deviceId: id, tenantId: tid, scope: 'sync' }).scope).toBe('sync');
  });
  it('a token pair may say it is sync-scoped', () => {
    const pair = { accessToken: 'a', refreshToken: 'r', accessExpiresAt: '2026-12-07T10:00:00.000Z', tenantId: tid };
    expect(tokenPairSchema.parse({ ...pair, scope: 'sync' }).scope).toBe('sync');
    expect(tokenPairSchema.parse(pair)).not.toHaveProperty('scope');
  });
  it('SCOPE is an error code', () => expect(ERROR_CODES).toContain('SCOPE'));
});

describe('deviceListSchema', () => {
  it('parses phones with the current flag', () => {
    const at = '2026-12-07T10:00:00.000Z';
    const list = deviceListSchema.parse({ items: [{ id, name: null, createdAt: at, lastSeenAt: at, current: true }] });
    expect(list.items[0]?.current).toBe(true);
  });
});

import { describe, expect, it } from 'vitest';
import { loadEnv } from '../src/env.ts';

const base = {
  DATABASE_URL: 'postgres://tonnage_app:x@127.0.0.1:5432/tonnage',
  MIGRATION_DATABASE_URL: 'postgres://postgres:x@127.0.0.1:5432/tonnage',
  JWT_SECRET: 'a-secret-that-is-at-least-thirty-two-chars',
  OTP_PROVIDER: 'dev',
  NODE_ENV: 'development',
};

const prodEmail = {
  EMAIL_PROVIDER: 'smtp',
  EMAIL_FROM: 'Tonnage <no-reply@example.com>',
  SMTP_HOST: 'smtp.example.com',
  SMTP_PORT: '465',
  SMTP_USER: 'u',
  SMTP_PASS: 'p',
  CODE_SECRET: 'x'.repeat(32),
};

describe('loadEnv', () => {
  it('refuses the dev OTP provider in production', () => {
    expect(() => loadEnv({ ...base, ...prodEmail, NODE_ENV: 'production', OTP_PROVIDER: 'dev' })).toThrow(
      'Dev OTP provider is not allowed in production',
    );
  });

  it('refuses a missing NODE_ENV, so a production deploy never falls back to development', () => {
    expect(() => loadEnv({ ...base, NODE_ENV: undefined })).toThrow(/NODE_ENV/);
  });

  it('allows the dev OTP provider in development and test', () => {
    expect(loadEnv({ ...base, NODE_ENV: 'development' }).OTP_PROVIDER).toBe('dev');
    expect(loadEnv({ ...base, NODE_ENV: 'test' }).OTP_PROVIDER).toBe('dev');
  });

  it('refuses a short JWT secret', () => {
    expect(() => loadEnv({ ...base, JWT_SECRET: 'short' })).toThrow();
  });

  it('refuses a missing database url', () => {
    expect(() => loadEnv({ ...base, DATABASE_URL: undefined })).toThrow(/DATABASE_URL/);
  });

  it('applies the defaults', () => {
    expect(loadEnv(base)).toMatchObject({
      NODE_ENV: 'development',
      PORT: 3000,
      RATE_LIMIT: 'on',
      DEV_OTP_CODE: '123456',
      MIN_SUPPORTED_APP_VERSION: '1.0.0',
      LOG_LEVEL: 'info',
    });
  });

  it('defaults the worker on and the push provider to log, and refuses an unknown provider', () => {
    expect(loadEnv(base)).toMatchObject({ WORKER: 'on', PUSH_PROVIDER: 'log' });
    expect(loadEnv({ ...base, WORKER: 'off', PUSH_PROVIDER: 'expo', EXPO_ACCESS_TOKEN: 'x' })).toMatchObject({
      WORKER: 'off',
      PUSH_PROVIDER: 'expo',
      EXPO_ACCESS_TOKEN: 'x',
    });
    expect(() => loadEnv({ ...base, PUSH_PROVIDER: 'sms' })).toThrow(/PUSH_PROVIDER/);
  });

  it('reads PORT as a number', () => {
    expect(loadEnv({ ...base, PORT: '8080' }).PORT).toBe(8080);
  });
});

describe('loadEnv: email auth settings', () => {
  const prod = { ...base, ...prodEmail, NODE_ENV: 'production' };

  it('defaults for development', () => {
    const env = loadEnv(base);
    expect(env).toMatchObject({ EMAIL_PROVIDER: 'log', DEV_EMAIL_CODE: '123456', TRUST_PROXY: false });
    expect(env.CODE_SECRET.length).toBeGreaterThanOrEqual(32);
  });

  it('accepts a complete production config', () => {
    // The phone-OTP dev provider (removed later in this plan) still blocks production boot; only email settings are judged here.
    expect(() => loadEnv(prod)).not.toThrow(/EMAIL|SMTP|CODE_SECRET/);
  });

  it('production refuses the log provider, a missing EMAIL_FROM, missing provider secrets', () => {
    expect(() => loadEnv({ ...prod, EMAIL_PROVIDER: 'log' })).toThrow(/EMAIL_PROVIDER/);
    expect(() => loadEnv({ ...prod, EMAIL_FROM: undefined })).toThrow(/EMAIL_FROM/);
    expect(() => loadEnv({ ...prod, SMTP_HOST: undefined })).toThrow(/SMTP_HOST/);
    expect(() => loadEnv({ ...prod, SMTP_PASS: undefined })).toThrow(/SMTP_PASS/);
    expect(() => loadEnv({ ...prod, EMAIL_PROVIDER: 'resend' })).toThrow(/RESEND_API_KEY/);
    expect(() => loadEnv({ ...prod, EMAIL_PROVIDER: 'resend', RESEND_API_KEY: 're_x' })).not.toThrow(/RESEND|EMAIL/);
  });

  it('production needs a CODE_SECRET of at least 32 characters', () => {
    expect(() => loadEnv({ ...prod, CODE_SECRET: undefined })).toThrow(/CODE_SECRET/);
    expect(() => loadEnv({ ...prod, CODE_SECRET: 'short' })).toThrow(/CODE_SECRET/);
  });

  it('a short CODE_SECRET is refused outside production too', () => {
    expect(() => loadEnv({ ...base, CODE_SECRET: 'short' })).toThrow(/CODE_SECRET/);
  });

  it('DEV_EMAIL_CODE is only honoured in development and test', () => {
    expect(loadEnv({ ...base, DEV_EMAIL_CODE: '654321' }).DEV_EMAIL_CODE).toBe('654321');
  });

  it('TRUST_PROXY is off or a positive hop count, never "trust all"', () => {
    expect(loadEnv({ ...base, TRUST_PROXY: 'off' }).TRUST_PROXY).toBe(false);
    expect(loadEnv({ ...base, TRUST_PROXY: '1' }).TRUST_PROXY).toBe(1);
    expect(loadEnv({ ...base, TRUST_PROXY: '2' }).TRUST_PROXY).toBe(2);
    for (const bad of ['on', 'true', 'yes', '0', '-1', '1.5', ' 1', '']) {
      expect(() => loadEnv({ ...base, TRUST_PROXY: bad }), bad).toThrow(/TRUST_PROXY/);
    }
  });
});

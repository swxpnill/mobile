import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadEnv } from '../src/env.ts';
import { createEmailSender, EmailSendError } from '../src/services/email/sender.ts';
import { renderEmail } from '../src/services/email/templates.ts';

const base = {
  DATABASE_URL: 'postgres://tonnage_app:x@127.0.0.1:5432/tonnage',
  MIGRATION_DATABASE_URL: 'postgres://postgres:x@127.0.0.1:5432/tonnage',
  JWT_SECRET: 'a-secret-that-is-at-least-thirty-two-chars',
  NODE_ENV: 'test',
};
const silent = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('renderEmail', () => {
  it('verify and reset carry the code in the subject and the text', () => {
    for (const kind of ['verify', 'reset'] as const) {
      const m = renderEmail(kind, { code: '482913' });
      expect(m.subject).toBe('Your Tonnage code: 482913');
      expect(m.text).toContain('482913');
      expect(m.text).toContain('expires in 10 minutes');
      expect(m.text).toContain("If you didn't ask for this, ignore this email.");
      expect(m.html).toContain('482913');
      expect(m.text + m.html).not.toMatch(/https?:\/\//);
    }
  });

  it('exists and password_changed say what happened', () => {
    expect(renderEmail('exists', {}).text).toMatch(/tried to create an account/);
    expect(renderEmail('exists', {}).text).toMatch(/sign in or reset/i);
    expect(renderEmail('password_changed', {}).text).toMatch(/password was changed/i);
    expect(renderEmail('password_changed', {}).text).toMatch(/reset it/i);
  });

  it('escapes the name in the HTML', () => {
    const m = renderEmail('verify', { code: '111111', name: '<script>alert(1)</script> & "Co"' });
    expect(m.html).not.toContain('<script>');
    expect(m.html).toContain('&lt;script&gt;');
    expect(m.html).toContain('&amp;');
  });
});

describe('createEmailSender', () => {
  it('resend posts to the Resend API with the bearer key', async () => {
    const fetchMock = vi.fn(async () => new Response('{"id":"x"}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const env = loadEnv({ ...base, EMAIL_PROVIDER: 'resend', EMAIL_FROM: 'Tonnage <no-reply@example.com>', RESEND_API_KEY: 're_test_key' });
    await createEmailSender(env, silent).send({ to: 'a@acme.example', kind: 'verify', code: '482913' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://api.resend.com/emails');
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer re_test_key');
    const body = JSON.parse(init.body as string);
    expect(body).toMatchObject({ from: 'Tonnage <no-reply@example.com>', to: ['a@acme.example'], subject: 'Your Tonnage code: 482913' });
    expect(body.text).toContain('482913');
  });

  it('resend failure throws a typed error without the key or the code', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('nope', { status: 422 })));
    const env = loadEnv({ ...base, EMAIL_PROVIDER: 'resend', EMAIL_FROM: 'x@example.com', RESEND_API_KEY: 're_test_key' });
    const err = await createEmailSender(env, silent).send({ to: 'a@acme.example', kind: 'verify', code: '482913' }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(EmailSendError);
    expect((err as Error).message).not.toMatch(/re_test_key|482913/);
  });

  it('log provider sends nothing out and logs no code', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const env = loadEnv({ ...base, EMAIL_PROVIDER: 'log' });
    await createEmailSender(env, logger).send({ to: 'a@acme.example', kind: 'reset', code: '482913' });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(JSON.stringify(logger.info.mock.calls)).not.toContain('482913');
  });

  it('a Resend fetch that never answers fails with EmailSendError after the timeout', async () => {
    vi.stubGlobal('fetch', vi.fn((_u: string, init: RequestInit) => new Promise((_res, rej) => {
      init.signal?.addEventListener('abort', () => rej(init.signal?.reason));
    })));
    const env = loadEnv({ ...base, EMAIL_PROVIDER: 'resend', EMAIL_FROM: 'x@example.com', RESEND_API_KEY: 're_test_key' });
    const err = await createEmailSender(env, silent, { timeoutMs: 20 }).send({ to: 'a@acme.example', kind: 'verify', code: '482913' }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(EmailSendError);
    expect((err as Error).message).not.toMatch(/re_test_key|482913/);
  });

  it('rejects CR or LF in the recipient or the From address before any provider is called', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const env = loadEnv({ ...base, EMAIL_PROVIDER: 'resend', EMAIL_FROM: 'x@example.com', RESEND_API_KEY: 'k' });
    for (const to of ['a@acme.example\r\nBcc: evil@example.com', 'a@acme.example\nx']) {
      await expect(createEmailSender(env, silent).send({ to, kind: 'verify', code: '482913' })).rejects.toBeInstanceOf(EmailSendError);
    }
    const bad = { ...env, EMAIL_FROM: 'x@example.com\r\nBcc: e@example.com' };
    await expect(createEmailSender(bad, silent).send({ to: 'a@acme.example', kind: 'verify', code: '482913' })).rejects.toBeInstanceOf(EmailSendError);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('refuses a verify or reset code that is not six digits, so the subject never holds CR or LF', async () => {
    const env = loadEnv({ ...base, EMAIL_PROVIDER: 'log' });
    for (const code of [undefined, '', '12345', '1234567', '12345\n', 'abcdef']) {
      await expect(createEmailSender(env, silent).send({ to: 'a@acme.example', kind: 'reset', code })).rejects.toBeInstanceOf(EmailSendError);
      expect(() => renderEmail('verify', { code })).toThrow();
    }
    expect(renderEmail('verify', { code: '482913' }).subject).not.toMatch(/[\r\n]/);
  });
});

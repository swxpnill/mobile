import { Writable } from 'node:stream';
import { afterEach, describe, expect, it } from 'vitest';
import { EmailSendError, type EmailMessage } from '../src/services/email/sender.ts';
import { buildTestApp, closeTestApps } from './helpers.ts';

afterEach(closeTestApps);

const DEVICE_A = '019a4c00-00ff-7000-8000-00000000000a';
const DEVICE_B = '019a4c00-00ff-7000-8000-00000000000b';
const PASSWORD = 'steel-raipur-26';
const NEW_PASSWORD = 'Granite-Orchard-731';
const THIRD_PASSWORD = 'Copper-Lantern-548';
/** Not the default dev code, so a hit can only be the code itself. */
const CODE = '907315';

/** Every line pino writes, as text. */
function capture() {
  const lines: string[] = [];
  const stream = new Writable({
    write(chunk, _enc, done) {
      lines.push(String(chunk));
      done();
    },
  });
  return { stream, text: () => lines.join('') };
}

const tick = () => new Promise((r) => setImmediate(r));

describe('no secrets in logs', () => {
  it('register, verify, login, forgot, reset and change leave no password, code or token in the captured pino stream', async () => {
    const log = capture();
    const sent: EmailMessage[] = [];
    // A provider that fails, so the failure path is logged too (and must not carry the code).
    const email = {
      async send(msg: EmailMessage) {
        sent.push(msg);
        throw new EmailSendError('test', 'provider refused');
      },
    };
    const t = await buildTestApp({
      env: { LOG_LEVEL: 'trace', DEV_EMAIL_CODE: CODE },
      logStream: log.stream,
      email,
    });
    await t.reset();
    const post = (url: string, payload: object, token?: string) =>
      t.app.inject({
        method: 'POST',
        url,
        payload,
        ...(token ? { headers: { authorization: `Bearer ${token}` } } : {}),
      });
    const who = { name: 'Asha Verma', email: 'asha.verma@x.example', mobile: '9800000001' };

    const reg = await post('/v1/auth/register', { ...who, password: PASSWORD, deviceId: DEVICE_A });
    expect(reg.statusCode).toBe(201); // a failed send never fails the request
    const verified = await post('/v1/auth/verify-email', { email: who.email, code: CODE, deviceId: DEVICE_A });
    expect(verified.statusCode).toBe(200);
    expect((await post('/v1/auth/login', { email: who.email, password: 'Wrong-Horse-Battery-1', deviceId: DEVICE_A })).statusCode).toBe(401);
    const login = await post('/v1/auth/login', { email: who.email, password: PASSWORD, deviceId: DEVICE_B });
    expect(login.statusCode).toBe(200);
    expect((await post('/v1/auth/password/forgot', { email: who.email, deviceId: DEVICE_A })).statusCode).toBe(202);
    const reset = await post('/v1/auth/password/reset', {
      email: who.email,
      code: CODE,
      newPassword: NEW_PASSWORD,
      deviceId: DEVICE_A,
    });
    expect(reset.statusCode).toBe(200);
    const resetBody = reset.json<{ accessToken: string; refreshToken: string }>();
    const changed = await post(
      '/v1/auth/password/change',
      { current: NEW_PASSWORD, new: THIRD_PASSWORD },
      resetBody.accessToken,
    );
    expect(changed.statusCode).toBe(200);
    await tick();

    // The emails did carry the code (so it was there to leak) and every one failed.
    expect(sent.filter((m) => m.code === CODE).map((m) => m.kind)).toEqual(['verify', 'reset']);
    const text = log.text();
    expect(text).toContain('email send failed');
    expect(text).toContain('"provider":"test"');

    const tokens = [verified, login, reset].flatMap((r) => {
      const b = r.json<{ accessToken: string; refreshToken: string }>();
      return [b.accessToken, b.refreshToken];
    });
    for (const secret of [PASSWORD, NEW_PASSWORD, THIRD_PASSWORD, 'Wrong-Horse-Battery-1', CODE, ...tokens]) {
      expect(text.includes(secret), `log contains a secret (${secret.slice(0, 4)}…)`).toBe(false);
    }
    // Something was logged at all (the capture works).
    expect(text).toContain('request completed');
  });
});

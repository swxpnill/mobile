import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { meSchema, plantSchema, userSchema, validationDetailsSchema } from '@tonnage/shared';
import {
  COMPANY,
  PEOPLE,
  type TargetFactory,
  call,
  expectError,
  expectOk,
  newKey,
  tokenFor,
  signUpAndJoin,
  useTarget,
} from '../harness.ts';

const plantBody = { companyId: COMPANY.GSL, name: 'Driftwood II', location: 'Raipur' };

export function register(factory: TargetFactory): void {
  describe('contract: pipeline', () => {
    const target = useTarget(factory);

    it('no token → 401 UNAUTHENTICATED with body exactly { code, message }', async () => {
      const res = await call(target(), 'GET', '/v1/me');
      expectError(res, 401, 'UNAUTHENTICATED');
      expect(Object.keys(res.body as object).sort()).toEqual(['code', 'message']);
    });

    it('a malformed or forged token → 401 UNAUTHENTICATED', async () => {
      const t = target();
      expectError(await call(t, 'GET', '/v1/me', { token: 'not-a-token' }), 401, 'UNAUTHENTICATED');
      const real = await tokenFor(t, PEOPLE.rahul);
      const forged = `${real.slice(0, -4)}${real.endsWith('AAAA') ? 'BBBB' : 'AAAA'}`;
      expectError(await call(t, 'GET', '/v1/me', { token: forged }), 401, 'UNAUTHENTICATED');
    });

    it('Review Focus 4: deactivate Pooja, her existing access token → 401 on next request', async () => {
      const t = target();
      const pooja = await tokenFor(t, PEOPLE.pooja);
      expectOk(await call(t, 'GET', '/v1/me', { token: pooja }), meSchema);
      const owner = await tokenFor(t, PEOPLE.rahul);
      expectOk(
        await call(t, 'POST', `/v1/users/${PEOPLE.pooja.id}/deactivate`, { token: owner }),
        userSchema,
      );
      expectError(await call(t, 'GET', '/v1/me', { token: pooja }), 401, 'UNAUTHENTICATED');
    });

    it('supervisor GET /v1/users → 403 FORBIDDEN', async () => {
      const t = target();
      const rohit = await tokenFor(t, PEOPLE.rohit);
      expectError(await call(t, 'GET', '/v1/users', { token: rohit }), 403, 'FORBIDDEN');
    });

    it('idempotent POST /v1/plants replayed with same key → same body, idempotent-replay: true, one plant created', async () => {
      const t = target();
      const owner = await tokenFor(t, PEOPLE.rahul);
      const key = newKey();
      const first = await call(t, 'POST', '/v1/plants', {
        token: owner,
        idempotencyKey: key,
        body: plantBody,
      });
      const replay = await call(t, 'POST', '/v1/plants', {
        token: owner,
        idempotencyKey: key,
        body: plantBody,
      });
      const created = expectOk(first, plantSchema, 201);
      expect(expectOk(replay, plantSchema, 201)).toEqual(created);
      expect(first.headers['idempotent-replay']).toBeUndefined();
      expect(replay.headers['idempotent-replay']).toBe('true');
      const list = expectOk(
        await call(t, 'GET', `/v1/plants?companyId=${COMPANY.GSL}`, { token: owner }),
        z.array(plantSchema),
      );
      expect(list.filter((p) => p.name === 'Driftwood II')).toHaveLength(1);
    });

    it('idempotency keys belong to the user: another user with the same key gets their own result', async () => {
      const t = target();
      const key = newKey();
      const rahul = await tokenFor(t, PEOPLE.rahul);
      const a = expectOk(
        await call(t, 'POST', '/v1/plants', {
          token: rahul,
          idempotencyKey: key,
          body: plantBody,
        }),
        plantSchema,
        201,
      );
      // A second owner, invited and signed in, reusing the same key, must not see Rahul's response.
      const second = expectOk(
        await call(t, 'POST', '/v1/users', {
          token: rahul,
          idempotencyKey: newKey(),
          body: { name: 'Second Owner', email: 'second.owner@acme.example', mobile: '9100000060', role: 'owner', plantIds: [] },
        }),
        userSchema,
        201,
      );
      const other = (await signUpAndJoin(t, { ...second, email: second.email! })).accessToken;
      const res = await call(t, 'POST', '/v1/plants', {
        token: other,
        idempotencyKey: key,
        body: { ...plantBody, name: 'Driftwood III' },
      });
      const b = expectOk(res, plantSchema, 201);
      expect(b.id).not.toBe(a.id);
      expect(res.headers['idempotent-replay']).toBeUndefined();
    });

    it('idempotent POST without key → 400 IDEMPOTENCY_KEY_REQUIRED', async () => {
      const t = target();
      const owner = await tokenFor(t, PEOPLE.rahul);
      expectError(
        await call(t, 'POST', '/v1/plants', { token: owner, body: plantBody }),
        400,
        'IDEMPOTENCY_KEY_REQUIRED',
      );
    });

    it('same key reused on a different route → 422 VALIDATION on idempotency-key', async () => {
      const t = target();
      const owner = await tokenFor(t, PEOPLE.rahul);
      const key = newKey();
      expectOk(
        await call(t, 'POST', '/v1/plants', { token: owner, idempotencyKey: key, body: plantBody }),
        plantSchema,
        201,
      );
      const err = expectError(
        await call(t, 'POST', '/v1/companies', {
          token: owner,
          idempotencyKey: key,
          body: { code: 'ZZ', name: 'Z Steels', gstin: null, orderPrefix: 'SO-ZZ' },
        }),
        422,
        'VALIDATION',
      );
      expect(validationDetailsSchema.parse(err.details)[0]?.path).toEqual(['idempotency-key']);
    });

    it('a malformed Idempotency-Key (200 characters, or with a space) → 422 VALIDATION at idempotency-key; nothing created', async () => {
      const t = target();
      const owner = await tokenFor(t, PEOPLE.rahul);
      for (const key of ['k'.repeat(200), 'has a space']) {
        const err = expectError(
          await call(t, 'POST', '/v1/plants', { token: owner, idempotencyKey: key, body: plantBody }),
          422,
          'VALIDATION',
        );
        expect(validationDetailsSchema.parse(err.details).map((d) => d.path)).toEqual([['idempotency-key']]);
      }
      // The longest allowed key, of every allowed character class, still works.
      const longest = `${'aZ9_.:-'.repeat(18)}ab`;
      expect(longest).toHaveLength(128);
      expectOk(
        await call(t, 'POST', '/v1/plants', { token: owner, idempotencyKey: longest, body: plantBody }),
        plantSchema,
        201,
      );
      const list = expectOk(
        await call(t, 'GET', `/v1/plants?companyId=${COMPANY.GSL}`, { token: owner }),
        z.array(plantSchema),
      );
      expect(list.filter((p) => p.name === 'Driftwood II')).toHaveLength(1);
    });

    it('two concurrent same-key POSTs → one plant; the other gets 409 IDEMPOTENCY_IN_PROGRESS or the replay', async () => {
      // Which of the two outcomes happens depends on timing: the second request either finds the
      // first still running (409) or already finished (replay). Both are correct; a second plant
      // never is. A serial target (the mock) always takes the replay path.
      const t = target();
      const owner = await tokenFor(t, PEOPLE.rahul);
      const key = newKey();
      const send = () =>
        call(t, 'POST', '/v1/plants', { token: owner, idempotencyKey: key, body: plantBody });
      const [a, b] = await Promise.all([send(), send()]);
      const [won, other] =
        a.status === 201 && a.headers['idempotent-replay'] === undefined ? [a, b] : [b, a];
      const created = expectOk(won, plantSchema, 201);
      expect(won.headers['idempotent-replay']).toBeUndefined();
      if (other.status === 409) {
        expectError(other, 409, 'IDEMPOTENCY_IN_PROGRESS');
      } else {
        expect(expectOk(other, plantSchema, 201)).toEqual(created);
        expect(other.headers['idempotent-replay']).toBe('true');
      }
      const list = expectOk(
        await call(t, 'GET', `/v1/plants?companyId=${COMPANY.GSL}`, { token: owner }),
        z.array(plantSchema),
      );
      expect(list.filter((p) => p.name === 'Driftwood II')).toHaveLength(1);
    });

    it('unknown route → 404 NOT_FOUND, with or without a token', async () => {
      const t = target();
      expectError(await call(t, 'GET', '/v1/nope'), 404, 'NOT_FOUND');
      const owner = await tokenFor(t, PEOPLE.rahul);
      expectError(await call(t, 'GET', '/v1/nope', { token: owner }), 404, 'NOT_FOUND');
      expectError(await call(t, 'DELETE', '/v1/companies', { token: owner }), 404, 'NOT_FOUND');
    });

    it('authentication is checked before the body: a bad body without a token → 401, not 422', async () => {
      const t = target();
      expectError(
        await call(t, 'PATCH', '/v1/me/preferences', { body: { unitBasis: 'lb' } }),
        401,
        'UNAUTHENTICATED',
      );
    });

    it('422 VALIDATION details are a list of { path, message }', async () => {
      const t = target();
      const rohit = await tokenFor(t, PEOPLE.rohit);
      const err = expectError(
        await call(t, 'PATCH', '/v1/me/preferences', { token: rohit, body: { unitBasis: 'lb' } }),
        422,
        'VALIDATION',
      );
      expect(validationDetailsSchema.parse(err.details)[0]?.path).toEqual(['unitBasis']);
    });
  });
}

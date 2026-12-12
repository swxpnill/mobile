import { SAMPLE_WORLD } from '@tonnage/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { withTenant } from '../src/db/client.ts';
import { loadUser } from '../src/http/auth-hook.ts';
import { closeTestApps } from './helpers.ts';
import { buildParity, type Parity } from './support/parity.ts';

afterEach(closeTestApps);

const T = SAMPLE_WORLD.ids.tenant;
const U = SAMPLE_WORLD.ids.users;

let p: Parity;
beforeEach(async () => {
  p = await buildParity();
});

describe('loadUser (runs on every business request)', () => {
  it('does not read the person profile: email and designation belong to /v1/me only', async () => {
    const statements: string[] = [];
    const user = await withTenant(p.t.db, T, async (tx) => {
      const run = tx.execute.bind(tx) as (q: unknown) => Promise<unknown>;
      (tx as unknown as { execute: (q: unknown) => Promise<unknown> }).execute = (q) => {
        statements.push(JSON.stringify((q as { queryChunks?: unknown }).queryChunks ?? q));
        return run(q);
      };
      return loadUser(tx, T, U.pooja);
    });
    expect(user).not.toBeNull();
    expect(statements.filter((s) => s.includes('auth_person_profile'))).toEqual([]);
    expect(user).not.toHaveProperty('email');
    expect(user).not.toHaveProperty('designation');
  });

  it('GET /v1/me still answers email and designation', async () => {
    const res = await p.api.call('GET', '/v1/me');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ email: expect.stringContaining('@') });
    expect(res.body).toHaveProperty('designation');
  });
});

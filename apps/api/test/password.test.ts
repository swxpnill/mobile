import { describe, expect, it } from 'vitest';
import { createPasswordHasher, dummyHash, needsRehash } from '../src/auth/password.ts';

describe('Argon2id password hasher', () => {
  const hasher = createPasswordHasher();

  it('round trips and uses the pinned parameters', async () => {
    const hash = await hasher.hash('steel-raipur-26');
    expect(hash.startsWith('$argon2id$v=19$m=19456,t=2,p=1$')).toBe(true);
    expect(await hasher.verify(hash, 'steel-raipur-26')).toBe(true);
    expect(await hasher.verify(hash, 'steel-raipur-27')).toBe(false);
  });

  it('salts every hash', async () => {
    expect(await hasher.hash('same-password-1')).not.toBe(await hasher.hash('same-password-1'));
  });

  it('answers false for a malformed hash instead of throwing', async () => {
    expect(await hasher.verify('not-a-hash', 'whatever-123')).toBe(false);
  });

  it('dummyHash is a real argon2id hash nobody matches', async () => {
    expect(dummyHash.startsWith('$argon2id$v=19$m=19456,t=2,p=1$')).toBe(true);
    expect(await hasher.verify(dummyHash, 'steel-raipur-26')).toBe(false);
  });

  it('needsRehash: current parameters no, weaker parameters or another algorithm yes', async () => {
    expect(needsRehash(await hasher.hash('steel-raipur-26'))).toBe(false);
    expect(needsRehash('$argon2id$v=19$m=4096,t=2,p=1$c29tZXNhbHRzb21l$aGFzaGhhc2hoYXNoaGFzaGhhc2g')).toBe(true);
    expect(needsRehash('$argon2id$v=19$m=19456,t=3,p=1$c29tZXNhbHRzb21l$aGFzaGhhc2hoYXNoaGFzaGhhc2g')).toBe(true);
    expect(needsRehash('$argon2id$v=19$m=19456,t=2,p=2$c29tZXNhbHRzb21l$aGFzaGhhc2hoYXNoaGFzaGhhc2g')).toBe(true);
    expect(needsRehash('$argon2i$v=19$m=19456,t=2,p=1$c29tZXNhbHRzb21l$aGFzaGhhc2hoYXNoaGFzaGhhc2g')).toBe(true);
    expect(needsRehash('garbage')).toBe(true);
  });
});

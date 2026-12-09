import { describe, it } from 'vitest';

describe('no secrets in logs', () => {
  // TODO(Task 6): needs POST /v1/auth/login. Send password `steel-raipur-26` through buildApp with a
  // captured pino logStream and assert the stream never contains it (also code, refresh and id tokens).
  it.todo('a login request leaves no password in the captured pino stream (Task 6)');
});

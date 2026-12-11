// What every sign-in shares (`enter.ts`): the person-token option and where a sign-in lands.
import type { Transport, TransportRequest } from '@tonnage/shared';
import { api } from '../src/api/client';
import { setTransport } from '../src/api/transport';
import { useSession } from '../src/auth/session';
import { completeVerify } from '../src/screens/account/enter';
import { loginAs, registerAndVerify } from './emailAuth';
import { type GuideCtx, guideSetup } from './guide-helpers';

let ctx: GuideCtx;
const router = { replace: jest.fn(), push: jest.fn(), back: jest.fn(), navigate: jest.fn() };


beforeEach(async () => {
  jest.clearAllMocks();
  ctx = await guideSetup();
});
afterEach(() => ctx.client.clear());

describe('api token option', () => {
  it('sends that bearer instead of the session token and never refreshes on a 401', async () => {
    const sent: TransportRequest[] = [];
    const t: Transport = { request: async (r) => (sent.push(r), { status: 401, headers: {}, body: { code: 'UNAUTHENTICATED', message: 'no' } }) };
    setTransport(t);
    const refresh = jest.spyOn(useSession.getState(), 'refresh');
    await expect(api('/v1/me', { token: 'person-token' })).rejects.toMatchObject({ status: 401 });
    expect(sent).toHaveLength(1);
    expect(sent[0]!.headers.authorization).toBe('Bearer person-token');
    expect(refresh).not.toHaveBeenCalled();
  });
});

describe('after a sign-in', () => {
  it('completeVerify: one business → signed in to it and Home', async () => {
    await completeVerify(router as never, await loginAs(ctx.mock, 'rahul.mehta@acme.example'));
    expect(useSession.getState().status).toBe('signedIn');
    expect(router.replace).toHaveBeenCalledWith('/');
  });

  it('completeVerify: an invitation → Invitations, signed in as the person', async () => {
    const dinesh = await registerAndVerify(ctx.mock, {
      name: 'Dinesh Nair',
      email: 'dinesh.nair@acme.example',
      mobile: '9100000017',
    });
    await completeVerify(router as never, dinesh);
    expect(useSession.getState().status).toBe('person');
    expect(router.replace).toHaveBeenCalledWith('/invitations');
  });
});

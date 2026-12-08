// Sign-up (design 2026-12-08): the pieces it shares with Verify.
import { type Transport, type TransportRequest, verifyResponseSchema } from '@tonnage/shared';
import { api } from '../src/api/client';
import { setTransport } from '../src/api/transport';
import { useSession } from '../src/auth/session';
import { completeVerify, isNewPerson } from '../src/screens/account/enter';
import { type GuideCtx, guideSetup } from './guide-helpers';

let ctx: GuideCtx;
const router = { replace: jest.fn(), push: jest.fn(), back: jest.fn(), navigate: jest.fn() };

async function verified(mobile: string) {
  const deviceId = await useSession.getState().ensureDeviceId();
  await ctx.mock.transport.request({ method: 'POST', path: '/v1/auth/request-code', headers: {}, body: { mobile } });
  const res = await ctx.mock.transport.request({ method: 'POST', path: '/v1/auth/verify', headers: {}, body: { mobile, code: '123456', deviceId } });
  return verifyResponseSchema.parse(res.body);
}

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

describe('after verify', () => {
  it('isNewPerson: a new number is new; an owner or an invited number is not', async () => {
    expect(isNewPerson(await verified('9900000088'))).toBe(true);
    expect(isNewPerson(await verified('9100000012'))).toBe(false);
    expect(isNewPerson(await verified('9100000017'))).toBe(false);
  });

  it('completeVerify: one business → signed in to it and Home', async () => {
    await completeVerify(router as never, await verified('9100000012'));
    expect(useSession.getState().status).toBe('signedIn');
    expect(router.replace).toHaveBeenCalledWith('/');
  });

  it('completeVerify: an invitation → Invitations, signed in as the person', async () => {
    await completeVerify(router as never, await verified('9100000017'));
    expect(useSession.getState().status).toBe('person');
    expect(router.replace).toHaveBeenCalledWith('/invitations');
  });
});

import type { Session } from '@tonnage/shared';
import { nextAccountRoute } from '../src/nav/accountRoute';

const person = { id: '019a4c00-0000-7000-8000-0000000000c1', mobile: '+919100000012', email: 'rahul.mehta@acme.example', name: 'Rahul Mehta' };
const membership = (tenantId: string, tenantName: string) => ({
  tenantId,
  tenantName,
  userId: '019a4c00-0000-7000-8000-0000000000a1',
  role: 'owner' as const,
  plantIds: [],
  lastUsedAt: null,
});
const A = '019a4c00-0000-7000-8000-0000000000b1';
const B = '019a4c00-0000-7000-8000-0000000000b2';
const invitation = {
  id: '019a4c00-0000-7000-8000-0000000000d1',
  tenantId: B,
  tenantName: 'Bansal Metals',
  role: 'supervisor' as const,
  plantIds: [],
  plantNames: [],
  invitedByName: 'Vikram Bansal',
  invitedAt: '2026-12-01T04:30:00.000Z',
  expiresAt: '2026-12-08T04:30:00.000Z',
};
const session = (s: Partial<Session>): Session => ({ person, tenants: [], invitations: [], ...s });

describe('nextAccountRoute', () => {
  it('a pending invitation comes first, even with businesses', () => {
    expect(nextAccountRoute(session({ tenants: [membership(A, 'Acme Group')], invitations: [invitation] }))).toEqual({
      kind: 'route',
      href: '/invitations',
    });
  });

  it('several businesses → Choose business, whatever was used last', () => {
    const s = session({ tenants: [membership(A, 'Acme Group'), membership(B, 'Bansal Metals')] });
    expect(nextAccountRoute(s)).toEqual({ kind: 'route', href: '/choose-business' });
    expect(nextAccountRoute(s, A)).toEqual({ kind: 'route', href: '/choose-business' });
  });

  it('exactly one business → straight into it', () => {
    expect(nextAccountRoute(session({ tenants: [membership(A, 'Acme Group')] }))).toEqual({ kind: 'tenant', tenantId: A });
  });

  it('nothing yet → New here', () => {
    expect(nextAccountRoute(session({}))).toEqual({ kind: 'route', href: '/new-here' });
  });
});

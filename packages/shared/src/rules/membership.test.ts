import { describe, expect, it } from 'vitest';
import { INVITATION_TTL_MS, initialsOf, membershipStatus } from './membership.ts';

const INVITED = '2026-12-01T04:30:00.000Z';
const invitedMs = Date.parse(INVITED);
const base = { active: true, joinedAt: null, declinedAt: null, invitedAt: INVITED };

describe('membershipStatus', () => {
  it('is inactive when the membership is not active, whatever else is set', () => {
    expect(membershipStatus({ ...base, active: false, joinedAt: INVITED }, invitedMs)).toBe('inactive');
  });

  it('is active once joined', () => {
    expect(membershipStatus({ ...base, joinedAt: INVITED }, invitedMs + INVITATION_TTL_MS * 3)).toBe('active');
  });

  it('is declined when declined and not joined', () => {
    expect(membershipStatus({ ...base, declinedAt: INVITED }, invitedMs)).toBe('declined');
  });

  it('is invited until 1 ms before seven days, expired exactly at seven days', () => {
    expect(INVITATION_TTL_MS).toBe(7 * 24 * 60 * 60 * 1000);
    expect(membershipStatus(base, invitedMs + INVITATION_TTL_MS - 1)).toBe('invited');
    expect(membershipStatus(base, invitedMs + INVITATION_TTL_MS)).toBe('expired');
  });
});

describe('initialsOf', () => {
  it('takes the first letter of the first two words, upper case', () => {
    expect(initialsOf('Agrawal Group')).toBe('AG');
    expect(initialsOf('R.K. Agarwal')).toBe('RA');
  });

  it('takes the first two letters of a single word, ignoring spaces', () => {
    expect(initialsOf('  tonnage ')).toBe('TO');
  });
});

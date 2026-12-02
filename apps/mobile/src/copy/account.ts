import type { Role } from '@tonnage/shared';

/**
 * Copy for sign-up and choosing a business (TON-62, canvas 47–51). Exact strings from the plan;
 * the screens add no wording of their own.
 */

const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;

/** "+91 91000 00012" is passed in already formatted (`formatMobile`). */
export const ACCOUNT_COPY = {
  signInNotes: [
    'Own a steel business? Sign up and create it.',
    'Staff are invited by their owner. Use the same number.',
    'One number works for several groups.',
  ],
  newHere: {
    title: 'You’re new here',
    lead: 'This number isn’t part of any business on Tonnage yet. How are you joining?',
    verified: (phone: string) => `${phone} verified`,
    ownerTitle: 'I run a steel business',
    ownerText: 'Create your business, add your companies and plants, then invite your team.',
    ownerGo: 'Create my business',
    invitedTitle: 'I was invited by my owner',
    invitedText: (phone: string) => `Ask your owner to add ${phone} in Tonnage → Users`,
    checkAgain: 'Check again',
    wrongNumber: 'Wrong number?',
    changeIt: 'Change it',
  },
  create: {
    title: 'Create your business',
    lead: 'Two things and you’re in. Companies, plants and products come next.',
    yourName: 'Your name',
    businessName: 'Business group name',
    businessHint: 'The name your team sees. Each company with its own GSTIN is added inside it.',
    preview: 'You’ll be the Owner',
    button: 'Create business',
    tenantLimit: 'You can create up to 5 businesses.',
    nameRule: 'Use 2 to 60 characters.',
  },
  invitations: {
    title: 'You’ve been invited',
    lead: 'Join to start working. You can belong to more than one business.',
    invitedBy: (name: string, ago: string) => `Invited by ${name} · ${ago}`,
    expiresIn: (days: number) => `Expires in ${days} ${days === 1 ? 'day' : 'days'}`,
    decline: 'Decline',
    join: 'Join',
    or: 'or',
    createOwn: 'Create your own business',
    gone: 'That invitation is no longer open.',
    expired: 'That invitation has expired. Ask your owner to send it again.',
  },
  choose: {
    signedInAs: (phone: string) => `Signed in as ${phone}`,
    title: 'Choose a business',
    switchTitle: 'Switch business',
    lead: (n: number) => `Your number is part of ${n} businesses. Switch any time from Profile.`,
    lastUsed: 'Last used',
    createNew: 'Create a new business',
    createNewText: 'Start another group with you as owner',
    signOut: 'Sign out',
    allUnits: 'all units',
  },
  switchRow: 'Switch business',
} as const;

/** What a role can do, on an invitation card (plan copy). */
export function roleLine(role: Role, plantNames: readonly string[]): string {
  const plants = plantNames.join(', ');
  switch (role) {
    case 'owner':
      return 'Everything, including money and settings';
    case 'city_staff':
      return 'Orders, dispatch, brokers and reports';
    case 'plant_head':
      return `Trucks and weights at ${plants}, no prices`;
    case 'supervisor':
      return `Weighs trucks at ${plants}, no prices`;
  }
}

/** "5 min ago", "2 h ago", "3 d ago" (from `now`). */
export function timeAgo(iso: string, now: number): string {
  const ms = Math.max(0, now - Date.parse(iso));
  if (ms < HOUR) return `${Math.max(1, Math.floor(ms / 60_000))} min ago`;
  if (ms < DAY) return `${Math.floor(ms / HOUR)} h ago`;
  return `${Math.floor(ms / DAY)} d ago`;
}

/** The invitation card's line: who sent it and when, or the days left once 2 or fewer remain. */
export function invitationLine(inv: { invitedByName: string | null; invitedAt: string; expiresAt: string }, now: number): string {
  const left = Date.parse(inv.expiresAt) - now;
  if (left <= 2 * DAY) return ACCOUNT_COPY.invitations.expiresIn(Math.max(1, Math.ceil(left / DAY)));
  return ACCOUNT_COPY.invitations.invitedBy(inv.invitedByName ?? 'your owner', timeAgo(inv.invitedAt, now));
}

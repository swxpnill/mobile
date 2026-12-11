import { formatMobile, type Person, type Role } from '@tonnage/shared';

/**
 * Copy for sign-up and choosing a business (TON-62, canvas 47–51). Exact strings from the plan;
 * the screens add no wording of their own.
 */

const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;

/** Emails and "+91 91000 00012" (already `formatMobile`d) are passed in ready to show. */
export const ACCOUNT_COPY = {
  /** The owner sign-up flow (design 2026-12-08). */
  signUp: {
    welcomeTitle: 'Create your business account',
    welcomeLead: 'Run orders, trucks and broker dues for all your companies in one place.',
    outline: [
      { title: 'Business details', detail: 'Your name and your group’s name' },
      { title: 'Mobile number', detail: 'You’ll sign in with it' },
      { title: 'Verify', detail: 'A 6-digit code, then a guided setup' },
    ],
    privacy: 'No password to remember. Your data stays inside your business, visible only to the people you add.',
    getStarted: 'Get started',
    haveAccount: 'Already use Tonnage?',
    signIn: 'Sign in',
    terms: 'By continuing you agree to the Terms and Privacy Policy.',
    steps: ['Business', 'Mobile', 'Verify'] as const,
    stepOf: (n: number) => `Step ${n} of 3`,
    detailsTitle: 'Business details',
    detailsLead: 'This is how your team will see your business.',
    yourName: 'Your full name',
    businessName: 'Business group name',
    businessHint: 'Add each company with its own GSTIN after this step.',
    ownerLine: (name: string) => (name.trim() ? `Owner · ${name.trim()}` : 'You’ll be the owner'),
    continue: 'Continue',
    mobileTitle: 'Your mobile number',
    mobileLead: (business: string) => `You’ll use it to sign in to ${business.trim() || 'your business'}. We’ll text a 6-digit code.`,
    mobile: 'Mobile number',
    mobileValid: 'Valid Indian mobile',
    mobilePrivacy: 'Used only for sign-in and for your team to reach you. Never shared.',
    sendCode: 'Send code',
    verifyTitle: 'Enter the code',
    sentTo: (masked: string) => `Sent to ${masked}.`,
    change: 'Change',
    resendIn: (s: number) => `Resend code in 0:${String(s).padStart(2, '0')}`,
    resend: 'Resend code',
    create: 'Create business account',
    autofill: 'The code fills in by itself when the SMS arrives.',
    createdTitle: (business: string) => `${business.trim()} is ready`,
    createdLead: 'You’re the owner. Next, a short guided setup: your companies, plants and products.',
    startSetup: 'Start setup',
    later: 'You can finish it later from Home.',
    existingTitle: 'You already have an account',
    existingLead: (masked: string) => `${masked} is already part of Tonnage. Sign in to continue.`,
    continueSignIn: 'Continue to sign in',
    expired: 'Your code has expired. Send a new one.',
  },
  /** Sign in's way to the owner sign-up (invited staff sign in with the number their owner added). */
  signInNewHere: { lead: 'New to Tonnage?', action: 'Create a business account' },
  newHere: {
    title: 'You’re new here',
    lead: 'Your email isn’t part of any business on Tonnage yet. How are you joining?',
    verified: (email: string) => `${email} verified`,
    ownerTitle: 'I run a steel business',
    ownerText: 'Create your business, add your companies and plants, then invite your team.',
    ownerGo: 'Create my business',
    invitedTitle: 'I was invited by my owner',
    /** "Ask your owner to invite {email} in Tonnage → Users. …", the email drawn bold between the parts. */
    invitedText: ['Ask your owner to invite ', ' in Tonnage → Users. Your invite appears here automatically.'] as const,
    checkAgain: 'Check again',
    otherEmail: 'Invited on a different email?',
    signInWithIt: 'Sign in with it',
  },
  create: {
    title: 'Create your business',
    lead: 'One thing and you’re in. Companies, plants and products come next — the setup guide shows you how.',
    /** The account card's second line: "{email} · +91 98999 00001". */
    accountLine: (email: string, mobile: string) => `${email} · ${mobile}`,
    yourName: 'Your name',
    businessName: 'Business group name',
    businessHint: 'The name your team sees. Each company with its own GSTIN is added inside it.',
    /** "You’ll be the Owner · full access", with "Owner" drawn in the brand colour. */
    preview: ['You’ll be the ', 'Owner', ' · full access'] as const,
    button: 'Create business',
    note: 'Free to start. You can rename it later in Settings.',
    tenantLimit: 'You can create up to 5 businesses.',
    nameRule: 'Use 2 to 60 characters.',
  },
  invitations: {
    title: 'You’ve been invited',
    /** "Invites sent to {email}. You can belong to more than one business.", the email drawn bold. */
    lead: ['Invites sent to ', '. You can belong to more than one business.'] as const,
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
    signedInAs: (account: string) => `Signed in as ${account}`,
    title: 'Choose a business',
    switchTitle: 'Switch business',
    lead: (n: number) => `Your account is part of ${n} businesses. Switch any time from Profile.`,
    lastUsed: 'Last used',
    createNew: 'Create a new business',
    createNewText: 'Start another group with you as owner',
    signOut: 'Sign out',
    allUnits: 'all units',
  },
  switchRow: 'Switch business',
  /** Your account on Security and the supervisor's Profile (TON-65): email, mobile, password. */
  account: {
    section: 'Account',
    email: 'Email',
    emailHint: 'You sign in with it.',
    mobile: 'Mobile number',
    change: 'Change',
    changeMobile: 'Change mobile number',
    mobileTitle: 'Your mobile number',
    mobileHint: 'Your team calls and WhatsApps you on it. You sign in with your email.',
    save: 'Save',
    mobileSaved: 'Mobile number saved',
    invalidMobile: 'Enter a 10-digit mobile number',
    changePassword: 'Change password',
  },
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

/**
 * How the account is named on screens 48–51: its sign-in email. A person from before email sign-in
 * (phone-era, until TON-65 PR 2 removes them) has none and is named by their mobile.
 */
export function accountName(person: Pick<Person, 'email' | 'mobile'>): string {
  return person.email ?? formatMobile(person.mobile);
}

import type { SetupStepKey } from '@tonnage/shared';

/** TON-62 PR 3a: Home setup card (canvas SetupHome), empty states, You're in. */
export const setupCopy = {
  title: (business: string) => `Let’s set up ${business}`,
  card: 'Set up Tonnage',
  doneOf: (n: number) => `${n} of 7 done`,
  lead: 'Each step opens with a guide beside you.',
  start: 'Start',
  skip: 'Skip for now',
  skipped: 'Skipped · Add later',
  waiting: 'After a product and a customer',
  waitingCompany: 'After your first company',
  hide: 'Hide guide — find it later in Help & tour',
  hidden: 'Guide hidden. Find it in Help & tour.',
  undo: 'Undo',
  hideFailed: 'Couldn’t hide the guide. Try again.',
  continueSetup: (n: number) => `Continue setup · ${n} of 7`,
  helpRow: 'Set up Tonnage',
  helpRowHint: 'The 7 steps to get your business ready',
  steps: {
    company: { label: 'Add your first company', hint: 'GSTIN, short code, order prefix' },
    plant: { label: 'Add a plant', hint: 'Where trucks are weighed' },
    products: { label: 'Add your products', hint: 'TMT, billet, angle… with conversion' },
    customers: { label: 'Add customers', hint: 'GSTIN, bill-to, ship-to, contacts' },
    partners: { label: 'Add brokers & transporters', hint: 'Commission per MT, phone numbers' },
    team: { label: 'Invite your team', hint: 'City staff, plant heads, supervisors' },
    firstOrder: { label: 'Create your first order', hint: 'Book it and split it by company' },
  } satisfies Record<SetupStepKey, { label: string; hint: string }>,
  youreIn: {
    title: (first: string) => `You’re in, ${first}`,
    supervisorBody: (plant: string) =>
      `No trucks for ${plant} yet. When your owner assigns one, it appears here and your phone buzzes.`,
    plantHeadBody: (plant: string) => `No orders for ${plant} yet. They appear here when the office books one.`,
    joined: (business: string, role: string) => `Joined ${business} as ${role}`,
    supervisorTour: 'Learn how weighing works · 1 min',
    plantHeadTour: 'See how Tonnage works · 1 min',
  },
} as const;

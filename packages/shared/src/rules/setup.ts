/**
 * TON-62 PR 3a: the owner's 7-step setup guide, worked out from what the business already has
 * (spec 2026-12-07-setup-guide-design §3.2). Pure: both backends gather the counts and call this.
 */

export const SETUP_STEPS = ['company', 'plant', 'products', 'customers', 'partners', 'team', 'firstOrder'] as const;
export type SetupStepKey = (typeof SETUP_STEPS)[number];
/** D4: only brokers-or-transporters and team may be skipped. */
export const SKIPPABLE_STEPS = ['partners', 'team'] as const;
export type SkippableStep = (typeof SKIPPABLE_STEPS)[number];

/** Counts of active records, first-created first. */
export interface SetupFacts {
  companies: { name: string; code: string }[];
  plants: { name: string; location: string }[];
  products: number;
  customers: number;
  brokers: number;
  transporters: number;
  /** Memberships other than the caller's, joined or invited (not declined). */
  teammates: number;
  firstOrderNumber: string | null;
}

/** What the business stored about its guide. */
export interface SetupStored {
  /** Created by sign-up: only these get the Home card. */
  offered: boolean;
  dismissed: boolean;
  skipped: readonly SetupStepKey[];
}

export type SetupStepState = 'done' | 'skipped' | 'todo';

export interface SetupStep {
  key: SetupStepKey;
  state: SetupStepState;
  summary: string | null;
  skippable: boolean;
  /** Steps that must be done first (plant waits for a company, first order for products and customers). */
  waitingFor: SetupStepKey[];
}

export interface SetupStatus {
  offered: boolean;
  dismissed: boolean;
  complete: boolean;
  /** Done or skipped (D4: skipped counts toward "x of 7"). */
  doneCount: number;
  total: 7;
  next: SetupStepKey | null;
  steps: SetupStep[];
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** "Alpha Ispat Pvt Ltd" → "Alpha Ispat": the name without its legal form. */
export function shortCompanyName(name: string): string {
  return name.replace(/\s+(pvt\.?\s+ltd\.?|private\s+limited|llp|ltd\.?|limited)$/i, '').trim();
}

function factsFor(f: SetupFacts): Record<SetupStepKey, { done: boolean; summary: string | null; waitingFor: SetupStepKey[] }> {
  const c = f.companies[0];
  const p = f.plants[0];
  const partners = [
    f.brokers > 0 ? plural(f.brokers, 'broker', 'brokers') : null,
    f.transporters > 0 ? plural(f.transporters, 'transporter', 'transporters') : null,
  ].filter((x): x is string => x !== null);
  return {
    company: { done: c !== undefined, summary: c ? `${shortCompanyName(c.name)} · ${c.code}` : null, waitingFor: [] },
    plant: {
      done: p !== undefined,
      summary: p ? `${p.name}, ${p.location}` : null,
      waitingFor: c === undefined ? ['company'] : [],
    },
    products: { done: f.products > 0, summary: f.products > 0 ? plural(f.products, 'product', 'products') : null, waitingFor: [] },
    customers: { done: f.customers > 0, summary: f.customers > 0 ? plural(f.customers, 'customer', 'customers') : null, waitingFor: [] },
    partners: { done: partners.length > 0, summary: partners.length > 0 ? partners.join(', ') : null, waitingFor: [] },
    team: { done: f.teammates > 0, summary: f.teammates > 0 ? plural(f.teammates, 'person', 'people') : null, waitingFor: [] },
    firstOrder: {
      done: f.firstOrderNumber !== null,
      summary: f.firstOrderNumber,
      waitingFor: [
        ...(f.products > 0 ? [] : (['products'] as const)),
        ...(f.customers > 0 ? [] : (['customers'] as const)),
      ],
    },
  };
}

export function setupStatus(f: SetupFacts, s: SetupStored): SetupStatus {
  const facts = factsFor(f);
  const skippable = new Set<SetupStepKey>(SKIPPABLE_STEPS);
  const steps: SetupStep[] = SETUP_STEPS.map((key) => {
    const x = facts[key];
    // Done is read from data and always wins over a skip made earlier.
    const state: SetupStepState = x.done ? 'done' : skippable.has(key) && s.skipped.includes(key) ? 'skipped' : 'todo';
    return { key, state, summary: x.summary, skippable: skippable.has(key), waitingFor: x.done ? [] : x.waitingFor };
  });
  const doneCount = steps.filter((x) => x.state !== 'todo').length;
  const next = steps.find((x) => x.state === 'todo' && x.waitingFor.length === 0)?.key ?? null;
  return {
    offered: s.offered,
    dismissed: s.dismissed,
    complete: doneCount === SETUP_STEPS.length,
    doneCount,
    total: 7,
    next,
    steps,
  };
}

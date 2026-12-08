import { displayNameSchema } from '@tonnage/shared';
import { ACCOUNT_COPY } from '../../copy/account';

/** The owner sign-up flow (design 2026-12-08): welcome, three numbered steps, then the outcome. */
export type SignUpStep = 'welcome' | 'details' | 'mobile' | 'verify' | 'created' | 'existing';

export interface SignUpState {
  step: SignUpStep;
  personName: string;
  tenantName: string;
  /** As typed (normalised when the code is sent). */
  mobile: string;
}

export const SIGN_UP_START: SignUpState = { step: 'welcome', personName: '', tenantName: '', mobile: '' };

const PREVIOUS: Partial<Record<SignUpStep, SignUpStep>> = { details: 'welcome', mobile: 'details', verify: 'mobile' };

/**
 * One step back, keeping every value. From the welcome the flow is left. Once the code has been
 * used (created, existing) there is no going back: the code is spent.
 */
export function signUpBack(s: SignUpState): SignUpState | 'leave' {
  if (s.step === 'welcome') return 'leave';
  const prev = PREVIOUS[s.step];
  return prev ? { ...s, step: prev } : s;
}

/** "Step n of 3" for the numbered steps; null elsewhere. */
export function signUpStepNumber(step: SignUpStep): 1 | 2 | 3 | null {
  return step === 'details' ? 1 : step === 'mobile' ? 2 : step === 'verify' ? 3 : null;
}

/** The first problem on Business details (the create-business rules: 2 to 60 characters). */
export function detailsProblem(s: SignUpState): { field: 'personName' | 'tenantName'; message: string } | null {
  for (const field of ['personName', 'tenantName'] as const) {
    if (!displayNameSchema.safeParse(s[field]).success) return { field, message: ACCOUNT_COPY.create.nameRule };
  }
  return null;
}

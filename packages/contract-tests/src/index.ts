import type { TargetFactory } from './harness.ts';
import { register as auth } from './suites/auth.contract.ts';
import { register as masters } from './suites/masters.contract.ts';
import { register as me } from './suites/me.contract.ts';
import { register as ledger } from './suites/ledger.contract.ts';
import { register as reports } from './suites/reports.contract.ts';
import { register as lifecycle } from './suites/order-lifecycle.contract.ts';
import { register as orders } from './suites/orders.contract.ts';
import { register as org } from './suites/org.contract.ts';
import { register as pipeline } from './suites/pipeline.contract.ts';
import { register as trucks } from './suites/trucks.contract.ts';
import { register as sync } from './suites/sync.contract.ts';
import { register as approval } from './suites/approval.contract.ts';
import { register as supervisors } from './suites/supervisors.contract.ts';
import { register as rejections } from './suites/rejections.contract.ts';
import { register as settings } from './suites/settings.contract.ts';
import { register as users } from './suites/users.contract.ts';
import { register as notifications } from './suites/notifications.contract.ts';
import { register as vehicleRequests } from './suites/vehicle-requests.contract.ts';
import { register as identity } from './suites/identity.contract.ts';
import { register as devices } from './suites/devices.contract.ts';
import { register as setup } from './suites/setup.contract.ts';
import { register as emailAuth } from './suites/email-auth.contract.ts';

export type { ContractFixtures, ContractTarget, TargetFactory } from './harness.ts';

/** Every contract suite, in run order. Each one builds (and closes) its own target. */
export const CONTRACT_SUITES: readonly ((factory: TargetFactory) => void)[] = [
  auth,
  pipeline,
  org,
  users,
  me,
  settings,
  masters,
  orders,
  lifecycle,
  vehicleRequests,
  trucks,
  sync,
  approval,
  supervisors,
  rejections,
  ledger,
  reports,
  notifications,
  identity,
  devices,
  setup,
  emailAuth,
];

/** The M1 suites (B1): sign-in, the request pipeline, companies and plants, users, /me, settings. */
export const M1_SUITES: readonly ((factory: TargetFactory) => void)[] = [
  auth,
  pipeline,
  org,
  users,
  me,
  settings,
];

/** The M2 suites (B2): customers, brokers, transporters and products; orders; the order lifecycle. */
export const M2_SUITES: readonly ((factory: TargetFactory) => void)[] = [masters, orders, lifecycle];

/** The M3 suites (B3): vehicle requests, trucks, weighment sync, approval, supervisors, Needs attention. */
export const M3_SUITES: readonly ((factory: TargetFactory) => void)[] = [
  vehicleRequests,
  trucks,
  sync,
  approval,
  supervisors,
  rejections,
];

/** The M4 suites (B4): broker money, the seven reports, notifications. */
export const M4_SUITES: readonly ((factory: TargetFactory) => void)[] = [ledger, reports, notifications];

/** The M5 suites (TON-62 PR 1): people, sign-up, businesses, invitations and switching business. */
export const M5_SUITES: readonly ((factory: TargetFactory) => void)[] = [identity];

/** The M6 suites (TON-62 PR 2): signed-in phones and sync-scoped tokens. */
export const M6_SUITES: readonly ((factory: TargetFactory) => void)[] = [devices];

/** The M7 suites (TON-62 PR 3a): the owner's setup guide status. */
export const M7_SUITES: readonly ((factory: TargetFactory) => void)[] = [setup];

/** The M8 suites (TON-65): email and password sign-in, codes, reset and invitations by email. */
export const M8_SUITES: readonly ((factory: TargetFactory) => void)[] = [emailAuth];

/** Declares the given suites against the target the factory builds. */
export function registerSuites(
  suites: readonly ((factory: TargetFactory) => void)[],
  factory: TargetFactory,
): void {
  for (const register of suites) register(factory);
}

/** Declares every contract suite against the target the factory builds. */
export function registerAll(factory: TargetFactory): void {
  registerSuites(CONTRACT_SUITES, factory);
}

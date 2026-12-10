import { COMMON_PASSWORDS } from './commonPasswords.ts';

export const PASSWORD_MIN_LENGTH = 8;
export const PASSWORD_MAX_LENGTH = 128;

/** Why a password is refused: too short or long, on the common list, built from the person's own details, or unchanged. */
export type PasswordProblem = 'length' | 'common' | 'personal' | 'same';

/**
 * The message a server puts in a 422 `VALIDATION` issue for each problem (mock and API). Apps map
 * them back with `passwordProblemsIn` (rules only a server can check: `same`, and `personal` for a
 * name the phone does not know); the contract suite pins them.
 */
export const PASSWORD_PROBLEM_MESSAGES: Readonly<Record<PasswordProblem, string>> = {
  length: 'Use 8 to 128 characters',
  common: 'That password is too common',
  personal: 'Leave your name and email out of the password',
  same: 'Choose a password you have not used before',
};

const PROBLEM_ORDER: readonly PasswordProblem[] = ['length', 'common', 'personal', 'same'];

/**
 * The password problems a refusal's `details` (a list of `{ path, message }`) lists at `field`, in
 * rule order, once each. Anything else (other fields, other messages, malformed details) is ignored.
 */
export function passwordProblemsIn(details: unknown, field: string): PasswordProblem[] {
  if (!Array.isArray(details)) return [];
  const found = new Set<PasswordProblem>();
  for (const issue of details as unknown[]) {
    if (typeof issue !== 'object' || issue === null) continue;
    const { path, message } = issue as { path?: unknown; message?: unknown };
    if (!Array.isArray(path) || path[0] !== field || typeof message !== 'string') continue;
    for (const p of PROBLEM_ORDER) if (PASSWORD_PROBLEM_MESSAGES[p] === message) found.add(p);
  }
  return PROBLEM_ORDER.filter((p) => found.has(p));
}

let common: Set<string> | undefined;

/** True when the password is on the list of common passwords (compared lowercased). */
export function isCommonPassword(pw: string): boolean {
  common ??= new Set(COMMON_PASSWORDS.split('\n'));
  return common.has(pw.toLowerCase());
}

/** Name parts shorter than this say too little to refuse a password for. */
const MIN_PERSONAL_PART = 3;

function personalParts(name?: string | null, email?: string | null): string[] {
  const parts: string[] = [];
  for (const part of (name ?? '').toLowerCase().split(/[^\p{L}\p{N}]+/u)) {
    if (part.length >= MIN_PERSONAL_PART) parts.push(part);
  }
  const local = (email ?? '').trim().toLowerCase().split('@')[0] ?? '';
  if (local.length >= MIN_PERSONAL_PART) parts.push(local);
  return parts;
}

/**
 * Everything wrong with a password, in a stable order; empty means acceptable. The password is
 * never trimmed (spaces count). `personal`: the password contains (case-insensitive) a name part of
 * 3 or more letters or the email's local part. `same`: it equals `oldPassword` exactly.
 */
export function passwordProblems(
  pw: string,
  ctx: { name?: string | null; email?: string | null; oldPassword?: string },
): PasswordProblem[] {
  const problems: PasswordProblem[] = [];
  if (pw.length < PASSWORD_MIN_LENGTH || pw.length > PASSWORD_MAX_LENGTH) problems.push('length');
  if (isCommonPassword(pw)) problems.push('common');
  const lower = pw.toLowerCase();
  if (personalParts(ctx.name, ctx.email).some((part) => lower.includes(part))) problems.push('personal');
  if (ctx.oldPassword !== undefined && pw === ctx.oldPassword) problems.push('same');
  return problems;
}

/**
 * A 0 to 4 score for the strength meter. Display only: it never decides whether a password is
 * accepted (`passwordProblems` does). One point each for 8+ characters, 12+, 16+, and three or more
 * kinds of character (lowercase, uppercase, digit, other). A common password scores 0.
 */
export function passwordStrength(pw: string): 0 | 1 | 2 | 3 | 4 {
  if (isCommonPassword(pw)) return 0;
  const kinds = [/\p{Ll}/u, /\p{Lu}/u, /\d/, /[^\p{L}\d]/u].filter((r) => r.test(pw)).length;
  const score = [pw.length >= 8, pw.length >= 12, pw.length >= 16, kinds >= 3].filter(Boolean).length;
  return score as 0 | 1 | 2 | 3 | 4;
}

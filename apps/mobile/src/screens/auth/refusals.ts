import { ApiError } from '../../api/client';
import { AUTH_COPY } from '../../copy/auth';
import { messageFor } from '../messages';
import { lockMinutes } from './authTime';

/** A refused request (register, forgot, resend) in the screens' words: RATE_LIMITED says how long. */
export function requestRefusal(e: unknown): string {
  if (e instanceof ApiError && e.code === 'RATE_LIMITED') {
    return AUTH_COPY.create.tooMany(lockMinutes(e.retryAfterSeconds));
  }
  return messageFor(e);
}

/** A refused emailed code (verify or reset) in the screens' words. */
export function codeRefusal(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.code === 'CODE_INVALID') return AUTH_COPY.verify.codeInvalid;
    if (e.code === 'CODE_EXPIRED') return AUTH_COPY.verify.codeExpired;
    if (e.code === 'CODE_LOCKED') return AUTH_COPY.verify.codeLocked;
  }
  return requestRefusal(e);
}

/** True when the refusal is about the code (the boxes are emptied), not the request or the password. */
export function isCodeRefusal(e: unknown): boolean {
  return (
    e instanceof ApiError &&
    (e.code === 'CODE_INVALID' || e.code === 'CODE_EXPIRED' || e.code === 'CODE_LOCKED')
  );
}

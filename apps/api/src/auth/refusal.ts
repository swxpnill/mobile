import type { ErrorCode } from '@tonnage/shared';
import { AppError } from '../http/errors.ts';

/**
 * A refusal, returned from a transaction so its writes (a failure counter, a spent try, a lock)
 * commit, then thrown as an `AppError` once the transaction is over (Ruling 5).
 */
export class Refusal {
  constructor(
    readonly status: number,
    readonly code: ErrorCode,
    readonly retryAfterSeconds?: number,
    readonly details?: unknown,
  ) {}
  toError(): AppError {
    return new AppError(this.status, this.code, this.details, this.retryAfterSeconds);
  }
}

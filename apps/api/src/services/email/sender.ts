import type { Env } from '../../env.ts';
import { createLogSender } from './log.ts';
import { createResendSender } from './resend.ts';
import { createSmtpSender } from './smtp.ts';
import type { EmailKind } from './templates.ts';

export type { EmailKind };

export interface EmailMessage {
  to: string;
  kind: EmailKind;
  code?: string | undefined;
  name?: string | null | undefined;
}

export interface EmailSender {
  send(msg: EmailMessage): Promise<void>;
}

/** Minimal logger shape (pino's `info`/`warn`/`error`), so tests can pass stubs. */
export interface EmailLog {
  info(obj: object, msg?: string): void;
  warn(obj: object, msg?: string): void;
  error(obj: object, msg?: string): void;
}

/** A send failed. The message never carries the code, the key or the password; callers log it and carry on. */
export class EmailSendError extends Error {
  readonly provider: string;
  constructor(provider: string, reason: string) {
    super(`email send failed (${provider}): ${reason}`);
    this.name = 'EmailSendError';
    this.provider = provider;
  }
}

export function createEmailSender(env: Env, log: EmailLog): EmailSender {
  switch (env.EMAIL_PROVIDER) {
    case 'smtp':
      return createSmtpSender(env);
    case 'resend':
      return createResendSender(env);
    default:
      return createLogSender(log);
  }
}

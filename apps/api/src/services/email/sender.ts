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

export interface SenderOptions {
  /** Per-request timeout of the SMTP and Resend providers (default 10 s). */
  timeoutMs?: number;
}

export const DEFAULT_TIMEOUT_MS = 10_000;

const HAS_LINE_BREAK = /[\r\n]/;

function createProvider(env: Env, log: EmailLog, timeoutMs: number): EmailSender {
  switch (env.EMAIL_PROVIDER) {
    case 'smtp':
      return createSmtpSender(env, timeoutMs);
    case 'resend':
      return createResendSender(env, timeoutMs);
    default:
      return createLogSender(log);
  }
}

/** The sender every caller gets: refuses header injection and a bad code before any provider is called. */
export function createEmailSender(env: Env, log: EmailLog, options: SenderOptions = {}): EmailSender {
  const inner = createProvider(env, log, options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  return {
    async send(msg) {
      if (HAS_LINE_BREAK.test(msg.to)) throw new EmailSendError('guard', 'recipient contains a line break');
      if (env.EMAIL_FROM !== undefined && HAS_LINE_BREAK.test(env.EMAIL_FROM)) {
        throw new EmailSendError('guard', 'from address contains a line break');
      }
      if ((msg.kind === 'verify' || msg.kind === 'reset') && !/^\d{6}$/.test(msg.code ?? '')) {
        throw new EmailSendError('guard', 'code must be six digits');
      }
      await inner.send(msg);
    },
  };
}

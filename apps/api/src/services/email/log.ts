import type { EmailLog, EmailSender } from './sender.ts';

/** Development and test: records that an email would go out. Never logs the code (dev code is DEV_EMAIL_CODE). */
export function createLogSender(log: EmailLog): EmailSender {
  return {
    async send(msg) {
      log.info({ emailKind: msg.kind }, 'email (log provider): not sent');
    },
  };
}

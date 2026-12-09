import type { Env } from '../../env.ts';
import { EmailSendError, type EmailSender } from './sender.ts';
import { renderEmail } from './templates.ts';

const URL = 'https://api.resend.com/emails';

/** Resend over `fetch`; no SDK. */
export function createResendSender(env: Env): EmailSender {
  return {
    async send(msg) {
      const { subject, text, html } = renderEmail(msg.kind, msg);
      let res: Response;
      try {
        res = await fetch(URL, {
          method: 'POST',
          headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ from: env.EMAIL_FROM, to: [msg.to], subject, text, html }),
        });
      } catch {
        throw new EmailSendError('resend', 'network error');
      }
      if (!res.ok) throw new EmailSendError('resend', `HTTP ${res.status}`);
    },
  };
}

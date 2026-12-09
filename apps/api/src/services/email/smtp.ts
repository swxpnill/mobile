import nodemailer from 'nodemailer';
import type { Env } from '../../env.ts';
import { EmailSendError, type EmailSender } from './sender.ts';
import { renderEmail } from './templates.ts';

/** Works with any SMTP server, e.g. Gmail (smtp.gmail.com, 465 or 587, with an app password). */
export function createSmtpSender(env: Env, timeoutMs = 10_000): EmailSender {
  const transport = nodemailer.createTransport({
    host: env.SMTP_HOST,
    port: env.SMTP_PORT,
    secure: env.SMTP_PORT === 465,
    // Any other port (587) must upgrade with STARTTLS before credentials are sent.
    ...(env.SMTP_PORT === 465 ? {} : { requireTLS: true }),
    connectionTimeout: timeoutMs,
    greetingTimeout: timeoutMs,
    socketTimeout: timeoutMs,
    auth: { user: env.SMTP_USER, pass: env.SMTP_PASS },
  });
  return {
    async send(msg) {
      const { subject, text, html } = renderEmail(msg.kind, msg);
      try {
        await transport.sendMail({ from: env.EMAIL_FROM, to: msg.to, subject, text, html });
      } catch (e) {
        // Only the error class and SMTP code: the library's message can echo addresses.
        const code = (e as { code?: unknown }).code;
        throw new EmailSendError('smtp', typeof code === 'string' ? code : 'unknown');
      }
    },
  };
}

/** Same names as the mock's outbox (`EmailKind` in packages/mock-api). */
export type EmailKind = 'verify' | 'reset' | 'exists' | 'password_changed';

export interface EmailData {
  code?: string | undefined;
  name?: string | null | undefined;
}

export interface RenderedEmail {
  subject: string;
  text: string;
  html: string;
}

const IGNORE = "If you didn't ask for this, ignore this email.";

export function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function wrap(greeting: string, before: string[], code?: string, after: string[] = []): string {
  const p = (xs: string[]) => xs.map((x) => '<p>' + escapeHtml(x) + '</p>').join('');
  const big = code ? '<p style="font-size:28px;letter-spacing:6px;font-weight:bold">' + escapeHtml(code) + '</p>' : '';
  return '<div style="font-family:sans-serif;font-size:15px;color:#111"><p>' + greeting + '</p>' + p(before) + big + p(after) + '</div>';
}

/** Plain text plus minimal HTML; no links. The name is only ever placed in HTML through `escapeHtml`. */
export function renderEmail(kind: EmailKind, data: EmailData): RenderedEmail {
  const hello = data.name ? `Hello ${data.name},` : 'Hello,';
  const helloHtml = data.name ? `Hello ${escapeHtml(data.name)},` : 'Hello,';
  switch (kind) {
    case 'verify':
    case 'reset': {
      const code = data.code ?? '';
      if (!/^\d{6}$/.test(code)) throw new Error('verify and reset emails need a six-digit code');
      const lead = kind === 'verify' ? 'Use this code to verify your email for Tonnage.' : 'Use this code to reset your Tonnage password.';
      const expiry = 'The code expires in 10 minutes.';
      return {
        subject: `Your Tonnage code: ${code}`,
        text: `${hello}\n\n${lead}\n\n${code}\n\n${expiry}\n${IGNORE}\n`,
        html: wrap(helloHtml, [lead], code, [expiry, IGNORE]),
      };
    }
    case 'exists': {
      const a = 'Someone tried to create an account with this email, but one already exists.';
      const b = 'To get in, sign in or reset the password instead.';
      return {
        subject: 'Tonnage: you already have an account',
        text: `${hello}\n\n${a}\n${b}\n\n${IGNORE}\n`,
        html: wrap(helloHtml, [a, b, IGNORE]),
      };
    }
    case 'password_changed': {
      const a = 'Your Tonnage password was changed.';
      const b = "If it wasn't you, reset it now from the sign-in screen.";
      return {
        subject: 'Your Tonnage password was changed',
        text: `${hello}\n\n${a}\n${b}\n`,
        html: wrap(helloHtml, [a, b]),
      };
    }
  }
}

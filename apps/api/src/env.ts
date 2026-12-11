import { z } from 'zod';

const envSchema = z.object({
  /** Required, no default: a deploy that forgets it must not boot as development (dev OTP). */
  NODE_ENV: z.enum(['development', 'test', 'production']),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  /** Runtime connection, as the `tonnage_app` role (never an owner, never BYPASSRLS). */
  DATABASE_URL: z.string().min(1),
  /** Migration connection, as the schema owner. */
  MIGRATION_DATABASE_URL: z.string().min(1),
  JWT_SECRET: z.string().min(32, 'JWT_SECRET must be at least 32 characters'),
  OTP_PROVIDER: z.enum(['dev']).default('dev'),
  DEV_OTP_CODE: z.string().default('123456'),
  MIN_SUPPORTED_APP_VERSION: z.string().default('1.0.0'),
  RATE_LIMIT: z.enum(['on', 'off']).default('on'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  /** How long a request's transaction waits for a row lock before giving up (503 BUSY). */
  DB_LOCK_TIMEOUT_MS: z.coerce.number().int().min(1).default(5_000),
  /** The longest any one statement of a request's transaction may run. */
  DB_STATEMENT_TIMEOUT_MS: z.coerce.number().int().min(1).default(15_000),
  /** The in-process pg-boss worker (outbox drain, digest, purge). Tests and the contract target run `off`. */
  WORKER: z.enum(['on', 'off']).default('on'),
  /** `log` accepts every push message and logs it; `expo` sends through Expo Push. */
  PUSH_PROVIDER: z.enum(['log', 'expo']).default('log'),
  /** Optional; used by the `expo` provider when set. */
  EXPO_ACCESS_TOKEN: z.string().min(1).optional(),
  /** `log` only prints that an email would be sent (development and test); production needs `smtp` or `resend`. */
  EMAIL_PROVIDER: z.enum(['log', 'smtp', 'resend']).default('log'),
  /** The From address, e.g. `Tonnage <no-reply@example.com>`. Required in production. */
  EMAIL_FROM: z.string().min(1).optional(),
  SMTP_HOST: z.string().min(1).optional(),
  SMTP_PORT: z.coerce.number().int().min(1).max(65535).optional(),
  SMTP_USER: z.string().min(1).optional(),
  SMTP_PASS: z.string().min(1).optional(),
  RESEND_API_KEY: z.string().min(1).optional(),
  /** HMAC key for email codes. Required in production; development and test fall back to a fixed dev value. */
  CODE_SECRET: z.string().min(32, 'CODE_SECRET must be at least 32 characters').optional(),
  /** The fixed email code of development and test. Ignored (undefined) in production. */
  DEV_EMAIL_CODE: z.string().min(1).default('123456'),
  /**
   * `off`, or how many proxies in front of the API append to X-Forwarded-For (Fastify `trustProxy: n`).
   * Never "trust all": the client could then choose its own address and dodge the per-IP limits.
   */
  TRUST_PROXY: z
    .string()
    .regex(/^(off|[1-9]\d*)$/, 'TRUST_PROXY must be off or a positive hop count')
    .default('off')
    .transform((v): false | number => (v === 'off' ? false : Number(v))),
});

/** Parsed environment with the email-auth settings resolved (see `loadEnv`). */
export type Env = Omit<z.infer<typeof envSchema>, 'CODE_SECRET' | 'DEV_EMAIL_CODE'> & {
  CODE_SECRET: string;
  DEV_EMAIL_CODE: string | undefined;
};

/** Never a real secret: used only when NODE_ENV is development or test and CODE_SECRET is not set. */
export const DEV_CODE_SECRET = 'dev-only-code-secret-0123456789abcdef-not-for-production';

function emailProblems(e: z.infer<typeof envSchema>): string[] {
  const out: string[] = [];
  if (e.EMAIL_PROVIDER === 'log') out.push('EMAIL_PROVIDER: the log provider is not allowed in production (use smtp or resend)');
  if (!e.EMAIL_FROM) out.push('EMAIL_FROM: required in production');
  if (e.EMAIL_PROVIDER === 'smtp') {
    for (const k of ['SMTP_HOST', 'SMTP_PORT', 'SMTP_USER', 'SMTP_PASS'] as const) {
      if (e[k] === undefined) out.push(`${k}: required for EMAIL_PROVIDER=smtp`);
    }
  }
  if (e.EMAIL_PROVIDER === 'resend' && !e.RESEND_API_KEY) out.push('RESEND_API_KEY: required for EMAIL_PROVIDER=resend');
  if (!e.CODE_SECRET) out.push('CODE_SECRET: required in production (at least 32 characters)');
  return out;
}

/** Parses and validates the process environment. Throws (so the API refuses to boot) on anything wrong. */
export function loadEnv(raw: NodeJS.ProcessEnv): Env {
  const parsed = envSchema.safeParse(raw);
  if (!parsed.success) {
    const lines = parsed.error.issues.map((i) => `${i.path.join('.') || '(env)'}: ${i.message}`);
    throw new Error(`Invalid environment: ${lines.join('; ')}`);
  }
  const data = parsed.data;
  const production = data.NODE_ENV === 'production';
  if (production) {
    const problems = emailProblems(data);
    if (problems.length > 0) throw new Error(`Invalid environment: ${problems.join('; ')}`);
  }
  const env: Env = {
    ...data,
    CODE_SECRET: data.CODE_SECRET ?? DEV_CODE_SECRET,
    DEV_EMAIL_CODE: production ? undefined : data.DEV_EMAIL_CODE,
  };
  // Allow-list, not deny-list: the fixed-code provider only where NODE_ENV says so explicitly.
  const devOtpAllowed = env.NODE_ENV === 'development' || env.NODE_ENV === 'test';
  if (env.OTP_PROVIDER === 'dev' && !devOtpAllowed) {
    throw new Error('Dev OTP provider is not allowed in production');
  }
  return env;
}

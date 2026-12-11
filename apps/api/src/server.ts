import Fastify, { LogController, type FastifyInstance } from 'fastify';
import { serializerCompiler } from 'fastify-type-provider-zod';
import type { DestinationStream } from 'pino';
import { v7 as uuidv7 } from 'uuid';
import { DevOtpProvider, type OtpProvider } from './auth/otp-provider.ts';
import { createOtpService } from './auth/otp.service.ts';
import { createEmailCodeService } from './auth/email-code.service.ts';
import { createLoginService } from './auth/login.service.ts';
import { createPasswordHasher, dummyHash, needsRehash } from './auth/password.ts';
import { createTokens } from './auth/tokens.ts';
import type { Clock } from './clock.ts';
import { configureTimeouts, type Db } from './db/client.ts';
import type { Env } from './env.ts';
import { registerBodyParsers } from './http/body-parser.ts';
import { registerErrorHandling, zodValidatorCompiler } from './http/errors.ts';
import { registerPipeline } from './http/route.ts';
import { authRoutes } from './routes/auth.ts';
import { emailAuthRoutes } from './routes/emailAuth.ts';
import { createEmailSender, type EmailSender } from './services/email/sender.ts';
import { companyRoutes } from './routes/companies.ts';
import { meRoutes } from './routes/me.ts';
import { draftRoutes } from './routes/drafts.ts';
import { homeRoutes } from './routes/home.ts';
import { notificationRoutes } from './routes/notifications.ts';
import { brokerRoutes } from './routes/brokers.ts';
import { reportRoutes } from './routes/reports.ts';
import { orderLifecycleRoutes } from './routes/orderLifecycle.ts';
import { orderRoutes } from './routes/orders.ts';
import { metaRoutes } from './routes/meta.ts';
import { partyRoutes } from './routes/parties.ts';
import { productRoutes } from './routes/products.ts';
import { plantRoutes } from './routes/plants.ts';
import { settingsRoutes } from './routes/settings.ts';
import { setupRoutes } from './routes/setup.ts';
import { rejectionRoutes } from './routes/rejections.ts';
import { truckRoutes } from './routes/trucks.ts';
import { vehicleRequestRoutes } from './routes/vehicleRequests.ts';
import { supervisorRoutes } from './routes/supervisor.ts';
import { sessionRoutes } from './routes/session.ts';
import { deviceRoutes } from './routes/devices.ts';
import { userRoutes } from './routes/users.ts';

export interface AppDeps {
  env: Env;
  db: Db;
  clock: Clock;
  otp?: OtpProvider;
  /** Where sign-in emails go (tests capture them); defaults to `EMAIL_PROVIDER`'s sender. */
  email?: EmailSender;
  /** Where log lines go (tests capture them); defaults to stdout. */
  logStream?: DestinationStream;
}

const REDACT = [
  'req.headers.authorization',
  'headers.authorization',
  'req.body.password',
  'body.password',
  'req.body.newPassword',
  'body.newPassword',
  'req.body.current',
  'body.current',
  'req.body.new',
  'body.new',
  'req.body.code',
  'body.code',
  'req.body.idToken',
  'body.idToken',
  'req.body.refreshToken',
  'body.refreshToken',
  'req.body.accessToken',
  'body.accessToken',
];

export async function buildApp(deps: AppDeps): Promise<FastifyInstance> {
  const { env } = deps;
  // A hop count or off: never `true`, which would believe a client's own X-Forwarded-For. Trusting the
  // first n hops is what Fastify's numeric `trustProxy` does; its types (5.12) declare only boolean, string,
  // string[] or a function, so the same rule is passed as a function.
  const hops = env.TRUST_PROXY;
  const trustProxy = hops === false ? false : (_address: string, hop: number) => hop < hops;
  const app = Fastify({
    trustProxy,
    logger: {
      level: env.LOG_LEVEL,
      redact: REDACT,
      ...(deps.logStream ? { stream: deps.logStream } : {}),
    },
    requestIdHeader: 'x-request-id',
    genReqId: () => uuidv7(),
    // One completion line per request comes from the onResponse hook below instead.
    logController: new LogController({ disableRequestLogging: true }),
  });
  app.setValidatorCompiler(zodValidatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  registerErrorHandling(app);
  registerBodyParsers(app);

  app.addHook('onSend', async (request, reply) => {
    reply.header('x-request-id', request.id);
  });
  // Never headers or bodies: only who, which route, the outcome and how long it took.
  app.addHook('onResponse', async (request, reply) => {
    const routeUrl = request.routeOptions.url;
    request.log.info(
      {
        tenantId: request.auth?.claims.kind === 'tenant' ? request.auth.claims.tenantId : null,
        userId: request.auth?.claims.kind === 'tenant' ? request.auth.claims.userId : null,
        route: routeUrl === undefined ? null : `${request.method} ${routeUrl}`,
        status: reply.statusCode,
        ms: Math.round(reply.elapsedTime),
      },
      'request completed',
    );
  });

  configureTimeouts(deps.db, { lockTimeoutMs: env.DB_LOCK_TIMEOUT_MS, statementTimeoutMs: env.DB_STATEMENT_TIMEOUT_MS });
  const tokens = createTokens(env.JWT_SECRET);
  registerPipeline(app, { db: deps.db, clock: deps.clock, tokens });
  const otp = createOtpService({
    db: deps.db,
    env,
    otp: deps.otp ?? new DevOtpProvider(app.log),
    tokens,
  });

  const login = createLoginService({
    db: deps.db,
    tokens,
    hasher: createPasswordHasher(),
    dummyHash,
    needsRehash,
    codes: createEmailCodeService({ env }),
    email: deps.email ?? createEmailSender(env, app.log),
  });

  await app.register(metaRoutes({ env }), { prefix: '/v1' });
  await app.register(companyRoutes, { prefix: '/v1' });
  await app.register(plantRoutes, { prefix: '/v1' });
  await app.register(settingsRoutes, { prefix: '/v1' });
  await app.register(setupRoutes, { prefix: '/v1' });
  await app.register(meRoutes, { prefix: '/v1' });
  await app.register(userRoutes({ tokens }), { prefix: '/v1' });
  await app.register(sessionRoutes({ tokens }), { prefix: '/v1' });
  await app.register(deviceRoutes({ tokens }), { prefix: '/v1' });
  await app.register(partyRoutes, { prefix: '/v1' });
  await app.register(productRoutes, { prefix: '/v1' });
  await app.register(draftRoutes, { prefix: '/v1' });
  await app.register(homeRoutes, { prefix: '/v1' });
  await app.register(orderRoutes, { prefix: '/v1' });
  await app.register(truckRoutes, { prefix: '/v1' });
  await app.register(supervisorRoutes, { prefix: '/v1' });
  await app.register(rejectionRoutes, { prefix: '/v1' });
  await app.register(vehicleRequestRoutes, { prefix: '/v1' });
  await app.register(orderLifecycleRoutes, { prefix: '/v1' });
  await app.register(notificationRoutes, { prefix: '/v1' });
  await app.register(brokerRoutes, { prefix: '/v1' });
  await app.register(reportRoutes, { prefix: '/v1' });
  await app.register(authRoutes({ env, otp, tokens }), {
    prefix: '/v1/auth',
  });
  await app.register(emailAuthRoutes({ env, login }), { prefix: '/v1/auth' });
  return app;
}

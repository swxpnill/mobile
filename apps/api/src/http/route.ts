import { can, plantScope, type Action, type HttpMethod, type PlantScope, type Role } from '@tonnage/shared';
import type { FastifyBaseLogger, FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { ZodType } from 'zod';
import { personById } from '../auth/people.ts';
import type { AccessClaims, Tokens } from '../auth/tokens.ts';
import type { Clock } from '../clock.ts';
import { withTenant, type Db, type Tx } from '../db/client.ts';
import { bearerClaims, loadAuthedUser, type AuthedUser } from './auth-hook.ts';
import { badBodyReason } from './body-parser.ts';
import { maybeRunDigest } from '../services/notify/digest.ts';
import { AppError, issueDetails } from './errors.ts';
import { claimKey, storeResult } from './idempotency.ts';
import { redactBody, toWire } from './redact.ts';

export type { AuthedUser } from './auth-hook.ts';

export interface RouteResult {
  status?: number;
  body?: unknown;
}

export interface RouteCtx<B, Q> {
  user: AuthedUser;
  scope: PlantScope;
  tx: Tx;
  params: Record<string, string>;
  query: Q;
  body: B;
  /** Request time from the injected clock. */
  now: number;
  /** Request headers, lower-case names (a repeated header keeps its last value). */
  headers: Record<string, string | undefined>;
  log: FastifyBaseLogger;
  /**
   * Runs `fn` once, after the request transaction committed and the response is decided as 2xx
   * (B4 Ruling 4). Never after a rollback or a returned non-2xx; a failing callback is logged.
   */
  afterCommit(fn: () => void | Promise<void>): void;
}

/**
 * The context of a route with `eventTransactions: true` (B3 Ruling 4): besides the request
 * transaction (auth, the Idempotency-Key claim, the stored answer), each unit of work can commit on
 * its own, on another pooled connection, in a transaction scoped to the caller's tenant.
 */
export interface EventRouteCtx<B, Q> extends RouteCtx<B, Q> {
  inOwnTransaction<T>(fn: (tx: Tx) => Promise<T>): Promise<T>;
}

/** The signed-in person on a `person` route, and the phone the token was issued to. */
export interface PersonAuth {
  id: string;
  mobile: string;
  name: string | null;
  /** The sign-in email; null for a phone-era person. */
  email: string | null;
  deviceId: string;
}

/**
 * A `person` route (TON-62: sign-up, choosing and switching business): any valid person or tenant
 * token; no tenant transaction, the handler opens its own. `claims` says which kind it was.
 */
export interface PersonRouteCtx<B, Q> {
  db: Db;
  person: PersonAuth;
  claims: AccessClaims;
  params: Record<string, string>;
  query: Q;
  body: B;
  now: number;
  log: FastifyBaseLogger;
}

/** Public routes run outside any request transaction (auth commits its refusals, Ruling 5). */
export interface PublicRouteCtx<B, Q> {
  db: Db;
  params: Record<string, string>;
  query: Q;
  body: B;
  now: number;
  log: FastifyBaseLogger;
}

/** A per-IP limit (`@fastify/rate-limit`, keyed by `req.ip`); applies only where the plugin is registered. */
export interface IpRateLimit {
  max: number;
  timeWindow: number;
}

interface CommonConfig<B, Q> {
  body?: ZodType<B>;
  query?: ZodType<Q>;
  /** Response schemas by status, serialized (and checked) by Fastify. */
  response?: Record<number, ZodType>;
}

export interface PublicRouteConfig<B, Q> extends CommonConfig<B, Q> {
  public: true;
  /** Per-IP limit, honoured when the enclosing plugin registered `@fastify/rate-limit` (RATE_LIMIT=on). */
  rateLimit?: IpRateLimit;
  person?: never;
  action?: never;
  idempotent?: never;
  handler(ctx: PublicRouteCtx<B, Q>): Promise<RouteResult>;
}

export interface PersonRouteConfig<B, Q> extends CommonConfig<B, Q> {
  person: true;
  public?: never;
  action?: never;
  idempotent?: never;
  handler(ctx: PersonRouteCtx<B, Q>): Promise<RouteResult>;
}

interface AuthedBase<B, Q> extends CommonConfig<B, Q> {
  public?: never;
  person?: never;
  action: Action;
  idempotent?: true;
  /**
   * Also accepts a sync-scoped token (a locked phone's sync, TON-62 PR 2). Every other route
   * refuses one with 401 `SCOPE`.
   */
  sync?: true;
}

export interface AuthedRouteConfig<B, Q> extends AuthedBase<B, Q> {
  eventTransactions?: never;
  handler(ctx: RouteCtx<B, Q>): Promise<RouteResult>;
}

/** A route whose handler commits units of work on their own (`ctx.inOwnTransaction`). */
export interface EventRouteConfig<B, Q> extends AuthedBase<B, Q> {
  eventTransactions: true;
  handler(ctx: EventRouteCtx<B, Q>): Promise<RouteResult>;
}

export interface RouteTableEntry {
  method: HttpMethod;
  url: string;
  public?: true;
  /** Needs a signed-in person (person or tenant token), not a business. */
  person?: true;
  action?: Action;
  idempotent?: true;
  /** Accepts a sync-scoped token. */
  sync?: true;
  /** The route validates a request body (checked after the permission, before the handler). */
  body?: true;
}

/** What every route needs from the app, plus the table of what `defineRoute` registered. */
export interface PipelineDeps {
  db: Db;
  clock: Clock;
  tokens: Tokens;
}

interface Pipeline extends PipelineDeps {
  routes: RouteTableEntry[];
}

/** Set by the bearer check (onRequest) on routes that need a user; null on public routes. */
export interface RequestAuth {
  claims: AccessClaims;
  now: number;
}

declare module 'fastify' {
  interface FastifyInstance {
    pipeline: Pipeline;
  }
  interface FastifyRequest {
    auth: RequestAuth | null;
  }
  interface FastifyContextConfig {
    /** Set by `defineRoute` only: the mark the onRoute guard looks for. */
    pipelineRoute?: true;
  }
}

/** Every API route goes through the pipeline (auth, policy, scope, transaction, redaction). */
const API_PREFIX = '/v1';

/** Decorates the root app; call before registering any route plugin. */
export function registerPipeline(app: FastifyInstance, deps: PipelineDeps): void {
  app.decorate('pipeline', { ...deps, routes: [] });
  app.decorateRequest('auth', null);
  // Structural, not by review: a route under /v1 that skipped `defineRoute` would skip every check
  // above. Hooks on the root reach routes registered in child plugins too; HEAD twins of GET routes
  // carry the same config.
  app.addHook('onRoute', (route) => {
    const url = route.url ?? route.path;
    const underApi = url === API_PREFIX || url.startsWith(`${API_PREFIX}/`);
    if (underApi && route.config?.pipelineRoute !== true) {
      const methods = Array.isArray(route.method) ? route.method.join(',') : route.method;
      throw new Error(`Route ${methods} ${url} is under ${API_PREFIX} but was not registered with defineRoute`);
    }
  });
}

/** What `defineRoute` registered on this app (child plugins share the root's table). */
export function routeTable(app: FastifyInstance): RouteTableEntry[] {
  return app.pipeline.routes.map((r) => ({ ...r }));
}

const is2xx = (s: number) => s >= 200 && s < 300;

function parseWith<T>(schema: ZodType<T> | undefined, value: unknown): T {
  const bad = badBodyReason(value);
  if (bad !== null) throw new AppError(422, 'VALIDATION', [{ path: [], message: bad }]);
  if (!schema) return value as T;
  const r = schema.safeParse(value);
  if (!r.success) throw new AppError(422, 'VALIDATION', issueDetails(r.error.issues));
  return r.data;
}

/** Fastify parses `?a=1&a=2` into an array; the contract (and the mock) take the last value. */
function lastValues(query: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries((query ?? {}) as Record<string, string | string[]>)) {
    const last = Array.isArray(v) ? v[v.length - 1] : v;
    if (last !== undefined) out[k] = last;
  }
  return out;
}

/**
 * Throws (a 500, and the request transaction rolls back) when a body does not match its response
 * schema. Fastify checks it again when it serializes, but only after the commit: checking here means
 * a broken body never comes with a committed write, nor with a stored result replayed for 24 h.
 */
function assertResponseShape(
  name: string,
  schemas: Record<number, ZodType> | undefined,
  status: number,
  views: readonly unknown[],
): void {
  const schema = schemas?.[status];
  if (!schema) return;
  for (const view of views) {
    const r = schema.safeParse(view ?? null);
    if (!r.success) {
      const paths = r.error.issues.map((i) => i.path.map(String).join('.') || '(root)').join(', ');
      throw new Error(`Response of ${name} (${status}) does not match its schema at: ${paths}`);
    }
  }
}

const paramsOf = (req: FastifyRequest) => (req.params ?? {}) as Record<string, string>;

const headersOf = (req: FastifyRequest): Record<string, string | undefined> =>
  Object.fromEntries(
    Object.entries(req.headers).map(([k, v]) => [k, Array.isArray(v) ? v[v.length - 1] : v]),
  );

/** A non-2xx result: thrown inside the transaction so it rolls back, then sent as returned. */
class NonSuccess {
  constructor(readonly sent: Sent) {}
}

/** What the handler (or a replay) answered, and for whom: redaction needs the caller's current role. */
interface Sent {
  role: Role;
  status: number;
  body: unknown;
  replay: boolean;
}

/**
 * Registers a route with the pipeline (Ruling 10): route match (404, Fastify) → bearer auth (401)
 * → user load and policy (403) → zod query/body (422) → idempotency → handler, scoped and in one
 * transaction with the idempotency row and activity → money redaction of the body.
 */
export function defineRoute<B = unknown, Q = Record<string, string>>(
  app: FastifyInstance,
  method: HttpMethod,
  url: string,
  config: PublicRouteConfig<B, Q>,
): void;
export function defineRoute<B = unknown, Q = Record<string, string>>(
  app: FastifyInstance,
  method: HttpMethod,
  url: string,
  config: PersonRouteConfig<B, Q>,
): void;
export function defineRoute<B = unknown, Q = Record<string, string>>(
  app: FastifyInstance,
  method: HttpMethod,
  url: string,
  config: AuthedRouteConfig<B, Q>,
): void;
export function defineRoute<B = unknown, Q = Record<string, string>>(
  app: FastifyInstance,
  method: HttpMethod,
  url: string,
  config: EventRouteConfig<B, Q>,
): void;
export function defineRoute<B = unknown, Q = Record<string, string>>(
  app: FastifyInstance,
  method: HttpMethod,
  url: string,
  config: PublicRouteConfig<B, Q> | PersonRouteConfig<B, Q> | AuthedRouteConfig<B, Q> | EventRouteConfig<B, Q>,
): void {
  const fullUrl = `${app.prefix}${url}`;
  const name = `${method} ${fullUrl}`;
  if (!config.public && !config.person && !config.action) {
    throw new Error(`Route ${name} must declare action, person or public`);
  }
  if (config.public && config.idempotent) throw new Error(`Route ${name}: public routes cannot be idempotent`);

  const pipeline = app.pipeline;
  const entry: RouteTableEntry = { method, url: fullUrl };
  if (config.public) entry.public = true;
  if (config.person) entry.person = true;
  if (config.action) entry.action = config.action;
  if (config.idempotent) entry.idempotent = true;
  if (!config.public && !config.person && config.sync) entry.sync = true;
  if (config.body) entry.body = true;
  pipeline.routes.push(entry);

  const schema = config.response ? { response: config.response } : undefined;
  const routeConfig = { pipelineRoute: true as const };

  if (config.public) {
    const c = config;
    app.route({
      method,
      url,
      config: c.rateLimit
        ? { ...routeConfig, rateLimit: { max: c.rateLimit.max, timeWindow: c.rateLimit.timeWindow, keyGenerator: (req: FastifyRequest) => req.ip } }
        : routeConfig,
      ...(schema ? { schema } : {}),
      handler: async (req, reply) => {
        const result = await c.handler({
          db: pipeline.db,
          params: paramsOf(req),
          query: parseWith(c.query, lastValues(req.query)),
          body: parseWith(c.body, req.body),
          now: pipeline.clock.now(),
          log: req.log,
        });
        return reply.code(result.status ?? 200).send(result.body ?? null);
      },
    });
    return;
  }

  if (config.person) {
    const c = config;
    app.route({
      method,
      url,
      config: routeConfig,
      ...(schema ? { schema } : {}),
      onRequest: async (req) => {
        const now = pipeline.clock.now();
        const claims = await bearerClaims(pipeline.tokens, req.headers.authorization, now);
        if (!claims) throw new AppError(401, 'UNAUTHENTICATED');
        if (claims.kind === 'tenant' && claims.scope === 'sync') throw new AppError(401, 'SCOPE');
        req.auth = { claims, now };
      },
      handler: async (req, reply) => {
        const auth = req.auth;
        if (!auth) throw new AppError(401, 'UNAUTHENTICATED');
        const person = await personById(pipeline.db, auth.claims.personId);
        if (!person) throw new AppError(401, 'UNAUTHENTICATED');
        const result = await c.handler({
          db: pipeline.db,
          person: { ...person, deviceId: auth.claims.deviceId },
          claims: auth.claims,
          params: paramsOf(req),
          query: parseWith(c.query, lastValues(req.query)),
          body: parseWith(c.body, req.body),
          now: auth.now,
          log: req.log,
        });
        return reply.code(result.status ?? 200).send(result.body ?? null);
      },
    });
    return;
  }

  const c = config;
  const action = c.action;
  app.route({
    method,
    url,
    config: routeConfig,
    ...(schema ? { schema } : {}),
    // Before the body is parsed, so a caller without a valid token never sees a body error.
    onRequest: async (req) => {
      const now = pipeline.clock.now();
      const claims = await bearerClaims(pipeline.tokens, req.headers.authorization, now);
      // A person token (no business chosen) never reaches a business route.
      if (claims?.kind !== 'tenant') throw new AppError(401, 'UNAUTHENTICATED');
      // A sync-only token reaches only the sync routes.
      if (claims.scope === 'sync' && !c.sync) throw new AppError(401, 'SCOPE');
      req.auth = { claims, now };
    },
    handler: async (req: FastifyRequest, reply: FastifyReply) => {
      const auth = req.auth;
      if (auth?.claims.kind !== 'tenant') throw new AppError(401, 'UNAUTHENTICATED'); // onRequest always sets it
      const { claims } = auth;
      const { now } = auth;
      // The aged-orders digest, lazily on the first request of the IST day from 09:00 (B4 Ruling 6a),
      // in its own transaction before this one. Its failure never fails the request.
      try {
        await maybeRunDigest(pipeline.db, claims.tenantId, now);
      } catch (e) {
        req.log.error({ err: e }, 'aged-orders digest failed');
      }
      const header = req.headers['idempotency-key'];
      const key = typeof header === 'string' ? header : '';
      let sent: Sent;
      let afterCommit: (() => void | Promise<void>)[] = [];
      try {
        sent = await withTenant(pipeline.db, claims.tenantId, async (tx): Promise<Sent> => {
          afterCommit = [];
          const u = await loadAuthedUser(tx, claims);
          if (!u) throw new AppError(401, 'UNAUTHENTICATED');
          const role = u.role;
          if (!can(role, action)) throw new AppError(403, 'FORBIDDEN');
          const query = parseWith(c.query, lastValues(req.query));
          const body = parseWith(c.body, req.body);

          const slot = { tenantId: u.tenantId, userId: u.id, key, route: name };
          if (c.idempotent) {
            if (!key) throw new AppError(400, 'IDEMPOTENCY_KEY_REQUIRED');
            const claim = await claimKey(tx, slot, now);
            if (claim.kind === 'replay') {
              assertResponseShape(name, c.response, claim.status, [redactBody(role, claim.body)]);
              return { role, status: claim.status, body: claim.body, replay: true };
            }
          }

          const ctx: RouteCtx<B, Q> = {
            user: u,
            scope: plantScope(u),
            tx,
            params: paramsOf(req),
            query,
            body,
            now,
            headers: headersOf(req),
            log: req.log,
            afterCommit: (fn) => {
              afterCommit.push(fn);
            },
          };
          const result = c.eventTransactions === true
            ? await (c as EventRouteConfig<B, Q>).handler({
                ...ctx,
                // A fresh pooled transaction, not a savepoint of this one: it commits on its own.
                inOwnTransaction: (fn) => withTenant(pipeline.db, u.tenantId, fn),
              })
            : await (c as AuthedRouteConfig<B, Q>).handler(ctx);
          const status = result.status ?? 200;
          const plain = toWire(result.body);
          // What this caller is sent, and the full body that is stored and replayed to other roles.
          const sentView = redactBody(role, plain);
          assertResponseShape(name, c.response, status, sentView === plain ? [plain] : [sentView, plain]);
          if (!is2xx(status)) throw new NonSuccess({ role, status, body: plain, replay: false });
          if (c.idempotent) await storeResult(tx, slot, status, plain, now);
          return { role, status, body: plain, replay: false };
        });
      } catch (e) {
        if (!(e instanceof NonSuccess)) throw e;
        sent = e.sent;
        afterCommit = [];
      }
      for (const fn of afterCommit) {
        try {
          await fn();
        } catch (e) {
          req.log.error({ err: e }, 'afterCommit callback failed');
        }
      }
      if (sent.replay) reply.header('idempotent-replay', 'true');
      return reply.code(sent.status).send(redactBody(sent.role, sent.body) ?? null);
    },
  });
}

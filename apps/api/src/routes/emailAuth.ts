import rateLimit from '@fastify/rate-limit';
import {
  changePasswordBodySchema,
  changePasswordResponseSchema,
  forgotPasswordBodySchema,
  loginBodySchema,
  registerBodySchema,
  registerResponseSchema,
  resendEmailCodeBodySchema,
  resetPasswordBodySchema,
  resetResponseSchema,
  verifyEmailBodySchema,
  verifyResponseSchema,
} from '@tonnage/shared';
import type { FastifyPluginAsync } from 'fastify';
import type { LoginService } from '../auth/login.service.ts';
import type { Env } from '../env.ts';
import { AppError } from '../http/errors.ts';
import { defineRoute } from '../http/route.ts';

const HOUR = 60 * 60_000;

/** Per-IP limits (spec 5.2): register and forgot 20 an hour, login 50 an hour. Off with RATE_LIMIT=off. */
export const IP_LIMITS = {
  register: { max: 20, timeWindow: HOUR },
  forgot: { max: 20, timeWindow: HOUR },
  login: { max: 50, timeWindow: HOUR },
} as const;

/**
 * `POST /v1/auth/{register,verify-email,verify-email/resend,login,password/forgot,password/reset,password/change}`
 * (TON-65, contract M8). Public except change (a person route). Not wrapped in a request transaction:
 * the login service commits refusals before throwing.
 */
export const emailAuthRoutes = (deps: { env: Pick<Env, 'RATE_LIMIT'>; login: LoginService }): FastifyPluginAsync => {
  const { login } = deps;
  return async (app) => {
    if (deps.env.RATE_LIMIT === 'on') {
      // Only routes that declare a limit are limited (`global: false`); the key is the client address
      // (`trustProxy` decides whether X-Forwarded-For is believed).
      await app.register(rateLimit, {
        global: false,
        keyGenerator: (req) => req.ip,
        errorResponseBuilder: () => new AppError(429, 'RATE_LIMITED'),
      });
    }

    defineRoute(app, 'POST', '/register', {
      public: true,
      rateLimit: IP_LIMITS.register,
      body: registerBodySchema,
      response: { 201: registerResponseSchema },
      handler: async ({ body, now, log }) => ({ status: 201, body: await login.register(body, now, log) }),
    });

    defineRoute(app, 'POST', '/verify-email', {
      public: true,
      body: verifyEmailBodySchema,
      response: { 200: verifyResponseSchema },
      handler: async ({ body, now, log }) => ({ body: await login.verifyEmail(body, now, log) }),
    });

    defineRoute(app, 'POST', '/verify-email/resend', {
      public: true,
      body: resendEmailCodeBodySchema,
      response: { 202: registerResponseSchema },
      handler: async ({ body, now, log }) => ({ status: 202, body: await login.resend(body, now, log) }),
    });

    defineRoute(app, 'POST', '/login', {
      public: true,
      rateLimit: IP_LIMITS.login,
      body: loginBodySchema,
      response: { 200: verifyResponseSchema },
      handler: async ({ body, now, log }) => ({ body: await login.login(body, now, log) }),
    });

    defineRoute(app, 'POST', '/password/forgot', {
      public: true,
      rateLimit: IP_LIMITS.forgot,
      body: forgotPasswordBodySchema,
      response: { 202: registerResponseSchema },
      handler: async ({ body, now, log }) => ({ status: 202, body: await login.forgot(body, now, log) }),
    });

    defineRoute(app, 'POST', '/password/reset', {
      public: true,
      body: resetPasswordBodySchema,
      response: { 200: resetResponseSchema },
      handler: async ({ body, now, log }) => ({ body: await login.reset(body, now, log) }),
    });

    defineRoute(app, 'POST', '/password/change', {
      person: true,
      body: changePasswordBodySchema,
      response: { 200: changePasswordResponseSchema },
      handler: async ({ person, body, now, log }) => ({ body: await login.change(person, body, now, log) }),
    });
  };
};

import { REPORT_KINDS, type ReportKind, buildReport, checkRange, istDateOf, reportQuerySchema, reportSchema } from '@tonnage/shared';
import type { FastifyInstance } from 'fastify';
import { AppError } from '../http/errors.ts';
import { defineRoute } from '../http/route.ts';
import { loadReportFacts } from '../services/reports/facts.ts';
import { loadSettings } from '../services/settings.ts';

const isKind = (s: string | undefined): s is ReportKind => REPORT_KINDS.some((k) => k === s);

/** `GET /v1/reports/:kind` (`reports.view`, owner and city staff): SQL facts, the shared aggregators (Ruling 10). */
export async function reportRoutes(app: FastifyInstance): Promise<void> {
  defineRoute(app, 'GET', '/reports/:kind', {
    action: 'reports.view',
    query: reportQuerySchema,
    response: { 200: reportSchema },
    async handler({ tx, user, params, query, now }) {
      const kind = params.kind;
      if (!isKind(kind)) throw new AppError(404, 'NOT_FOUND');
      const { from, to, ...rest } = query;
      const today = istDateOf(now);
      // "Pending orders" is as of now: its range is not checked either.
      const range = kind === 'pending-orders' ? 'ok' : checkRange(from, to, today);
      if (range === 'ORDER') throw new AppError(422, 'VALIDATION', [{ path: ['to'], message: 'To is before from' }]);
      if (range === 'FUTURE') throw new AppError(422, 'VALIDATION', [{ path: ['to'], message: 'Date cannot be in the future' }]);
      if (range === 'TOO_LONG') throw new AppError(422, 'VALIDATION', [{ path: ['from'], message: 'The range is too long' }]);
      const facts = await loadReportFacts(tx, kind, kind === 'pending-orders' ? null : { from, to });
      const { agedOrderDays } = await loadSettings(tx, user.tenantId);
      return { body: buildReport(kind, facts, { from, to, today, agedOrderDays, ...rest }) };
    },
  });
}

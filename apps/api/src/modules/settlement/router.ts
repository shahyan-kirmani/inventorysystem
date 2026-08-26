import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  PERMISSIONS,
  idParam,
  ignoreLineBody,
  importSettlementBody,
  matchLineBody,
  reconciliationQuery,
  settlementLineQuery,
  settlementQuery,
  unmatchLineBody,
} from '@inventory/shared';
import { parseBody, parseParams, parseQuery } from '../../lib/validate';
import { sendCsv, type CsvColumn } from '../../lib/csv';
import { MAPPERS } from './mappers';
import * as service from './service';

/**
 * Contribution export. Estimated and variance are only known for the whole
 * report, not per platform, so they are blank on the platform rows.
 */
interface ContributionCsvRow {
  platformCode: string;
  orderCount: number;
  totalActual: string;
  totalCogs: string;
  totalContribution: string;
  totalEstimated?: string;
  totalVariance?: string;
}

const CONTRIBUTION_CSV: CsvColumn<ContributionCsvRow>[] = [
  { header: 'platform', value: (r) => r.platformCode },
  { header: 'orders', value: (r) => r.orderCount },
  { header: 'estimated_settlement', value: (r) => r.totalEstimated ?? '' },
  { header: 'actual_settlement', value: (r) => r.totalActual },
  { header: 'variance', value: (r) => r.totalVariance ?? '' },
  { header: 'cogs', value: (r) => r.totalCogs },
  { header: 'contribution', value: (r) => r.totalContribution },
];

/** HTTP only. Zod schema plus a permission on every route. */
export default async function settlementRouter(app: FastifyInstance): Promise<void> {
  const read = [app.authenticate, app.requirePermission(PERMISSIONS.SETTLEMENT_READ)];
  const write = [
    app.authenticate,
    app.requirePermission(PERMISSIONS.SETTLEMENT_WRITE),
    app.idempotent,
  ];

  /** The formats the importer understands, for the upload screen. */
  app.get('/settlement/mappers', { preHandler: read }, async () =>
    MAPPERS.map((mapper) => ({
      code: mapper.code,
      name: mapper.name,
      requiredHeaders: mapper.requiredHeaders,
    })),
  );

  app.post('/settlements/import', { preHandler: write }, async (req, reply) => {
    const body = parseBody(importSettlementBody, req.body);
    const result = await service.importSettlement(body, req.auditContext);
    return reply.status(body.dryRun ? 200 : 201).send(result);
  });

  app.get('/settlements', { preHandler: read }, async (req) =>
    service.listSettlements(parseQuery(settlementQuery, req.query)),
  );

  app.get('/settlements/:id', { preHandler: read }, async (req) => {
    const { id } = parseParams(idParam, req.params);
    return service.getSettlement(id);
  });

  /** The unmatched queue lives here: ?matchStatus=unmatched. */
  app.get('/settlement-lines', { preHandler: read }, async (req) =>
    service.listSettlementLines(parseQuery(settlementLineQuery, req.query)),
  );

  app.post('/settlement-lines/:id/match', { preHandler: write }, async (req) => {
    const { id } = parseParams(idParam, req.params);
    const body = parseBody(matchLineBody, req.body);
    return service.matchLine(id, body.orderId, body.note, req.auditContext);
  });

  app.post('/settlement-lines/:id/unmatch', { preHandler: write }, async (req) => {
    const { id } = parseParams(idParam, req.params);
    const body = parseBody(unmatchLineBody, req.body ?? {});
    return service.unmatchLine(id, body.note, req.auditContext);
  });

  app.post('/settlement-lines/:id/ignore', { preHandler: write }, async (req) => {
    const { id } = parseParams(idParam, req.params);
    const body = parseBody(ignoreLineBody, req.body);
    return service.ignoreLine(id, body.note, req.auditContext);
  });

  /** Per-order reconciliation; ?onlyVariances=true for the exception list. */
  app.get('/reconciliation', { preHandler: read }, async (req) => {
    const query = parseQuery(reconciliationQuery, req.query);
    return service.listReconciliations({
      page: query.page,
      pageSize: query.pageSize,
      platformId: query.platformId,
      onlyVariances: query.onlyVariances,
    });
  });

  const contributionQuery = z.object({
    from: z
      .string()
      .trim()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .optional(),
    to: z
      .string()
      .trim()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .optional(),
    platformId: z.coerce.number().int().positive().optional(),
    format: z.enum(['json', 'csv']).default('json'),
  });

  /** Contribution from what was actually paid, not from what was estimated. */
  app.get('/reports/contribution', { preHandler: read }, async (req, reply) => {
    const query = parseQuery(contributionQuery, req.query);
    const report = await service.contributionReport(query);

    if (query.format !== 'csv') return report;

    // The per-platform breakdown is the row-shaped part; the totals go on as a
    // final "All platforms" line so the file balances on its own.
    const rows: ContributionCsvRow[] = [
      ...report.byPlatform,
      {
        platformCode: 'All platforms',
        orderCount: report.orderCount,
        totalActual: report.totalActual,
        totalCogs: report.totalCogs,
        totalContribution: report.totalContribution,
        totalEstimated: report.totalEstimated,
        totalVariance: report.totalVariance,
      },
    ];

    const filename = `contribution-${report.from ?? 'all'}-${report.to ?? 'all'}.csv`;
    return sendCsv(reply, filename, rows, CONTRIBUTION_CSV);
  });
}

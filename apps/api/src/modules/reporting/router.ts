import type { FastifyInstance } from 'fastify';
import {
  PERMISSIONS,
  dashboardQuery,
  draftPoFromReorderBody,
  idParam,
  notificationQuery,
  reorderQuery,
  salesReportQuery,
  upsertReorderSettingsBody,
} from '@inventory/shared';
import { parseBody, parseParams, parseQuery } from '../../lib/validate';
import * as service from './service';

/** HTTP only. Zod schema plus a permission on every route. */
export default async function reportingRouter(app: FastifyInstance): Promise<void> {
  const read = [app.authenticate, app.requirePermission(PERMISSIONS.REPORT_READ)];

  app.get('/dashboard', { preHandler: read }, async (req) =>
    service.getDashboard(parseQuery(dashboardQuery, req.query)),
  );

  /* ------------------------------------------------------------- reorder */

  app.get(
    '/reorder/recommendations',
    { preHandler: [app.authenticate, app.requirePermission(PERMISSIONS.PURCHASING_READ)] },
    async (req) => service.listReorderRecommendations(parseQuery(reorderQuery, req.query)),
  );

  app.put(
    '/reorder/settings',
    {
      preHandler: [
        app.authenticate,
        app.requirePermission(PERMISSIONS.PURCHASING_WRITE),
        app.idempotent,
      ],
    },
    async (req) => {
      const body = parseBody(upsertReorderSettingsBody, req.body);
      return service.upsertReorderSettings(body, req.auditContext);
    },
  );

  /** One-click draft PO from the recommendations screen. */
  app.post(
    '/reorder/draft-po',
    {
      preHandler: [
        app.authenticate,
        app.requirePermission(PERMISSIONS.PURCHASING_WRITE),
        app.idempotent,
      ],
    },
    async (req, reply) => {
      const body = parseBody(draftPoFromReorderBody, req.body);
      const po = await service.draftPoFromReorder(body, req.auditContext);
      return reply.status(201).send(po);
    },
  );

  /* ------------------------------------------------------- notifications */

  app.get('/notifications', { preHandler: [app.authenticate] }, async (req) =>
    service.listNotifications(parseQuery(notificationQuery, req.query), req.user!.id),
  );

  app.post(
    '/notifications/:id/read',
    { preHandler: [app.authenticate, app.idempotent] },
    async (req) => {
      const { id } = parseParams(idParam, req.params);
      return service.markNotificationRead(id);
    },
  );

  /* ------------------------------------------------------------- reports */

  /**
   * Sales by date, product, variant or platform. `format=csv` returns text/csv
   * with a Content-Disposition so a browser downloads it.
   */
  app.get('/reports/sales', { preHandler: read }, async (req, reply) => {
    const query = parseQuery(salesReportQuery, req.query);
    const report = await service.salesReport(query);

    if (query.format === 'csv') {
      const filename = `sales-by-${query.groupBy}-${query.from ?? 'all'}-${query.to ?? 'all'}.csv`;
      return reply
        .header('Content-Type', 'text/csv; charset=utf-8')
        .header('Content-Disposition', `attachment; filename="${filename}"`)
        .send(service.toCsv(report));
    }

    return report;
  });
}

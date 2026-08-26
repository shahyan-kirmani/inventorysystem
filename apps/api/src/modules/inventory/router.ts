import type { FastifyInstance } from 'fastify';
import type { LedgerRow, StockLevelRow } from '@inventory/shared';
import { z } from 'zod';
import {
  CSV_EXPORT_MAX_ROWS,
  PERMISSIONS,
  createAdjustmentBody,
  createReceiptBody,
  createReservationBody,
  createTransferBody,
  idParam,
  importStockBody,
  ledgerQuery,
  releaseReservationBody,
  stockLevelQuery,
} from '@inventory/shared';
import { parseBody, parseParams, parseQuery } from '../../lib/validate';
import { attachmentFilename, sendCsv, type CsvColumn } from '../../lib/csv';
import { ForbiddenError } from '../../lib/errors';
import { STOCK_IMPORT_TEMPLATE, importStock } from './import.service';
import * as service from './service';

/**
 * Export column sets. Serialising a row for a spreadsheet is presentation, so it
 * lives in the HTTP layer next to the routes that send it.
 */
const STOCK_CSV: CsvColumn<StockLevelRow>[] = [
  { header: 'sku', value: (r) => r.sku },
  { header: 'product', value: (r) => r.productName },
  { header: 'variant', value: (r) => r.variantName },
  { header: 'warehouse', value: (r) => r.warehouseCode },
  { header: 'on_hand', value: (r) => r.onHand },
  { header: 'reserved', value: (r) => r.reserved },
  { header: 'available', value: (r) => r.available },
  { header: 'in_transit', value: (r) => r.inTransit },
  { header: 'projected', value: (r) => r.projected },
  { header: 'avg_unit_cost', value: (r) => r.avgUnitCost },
  { header: 'stock_value', value: (r) => r.stockValue },
  { header: 'updated_at', value: (r) => r.updatedAt },
];

const LEDGER_CSV: CsvColumn<LedgerRow>[] = [
  { header: 'id', value: (r) => r.id },
  { header: 'created_at', value: (r) => r.createdAt },
  { header: 'sku', value: (r) => r.sku },
  { header: 'product', value: (r) => r.productName },
  { header: 'warehouse', value: (r) => r.warehouseCode },
  { header: 'movement_type', value: (r) => r.movementType },
  { header: 'qty_delta', value: (r) => r.qtyDelta },
  { header: 'reserved_delta', value: (r) => r.reservedDelta },
  { header: 'in_transit_delta', value: (r) => r.inTransitDelta },
  { header: 'on_hand_after', value: (r) => r.onHandAfter },
  { header: 'reserved_after', value: (r) => r.reservedAfter },
  { header: 'unit_cost', value: (r) => r.unitCost },
  { header: 'avg_unit_cost_after', value: (r) => r.avgUnitCostAfter },
  { header: 'ref_type', value: (r) => r.refType },
  { header: 'ref_id', value: (r) => r.refId },
  { header: 'reason', value: (r) => r.reason },
  { header: 'correlation_id', value: (r) => r.correlationId },
  { header: 'user', value: (r) => r.userName },
];

/** HTTP only. Every route has a Zod schema and a permission; mutations are idempotent. */
export default async function inventoryRouter(app: FastifyInstance): Promise<void> {
  const read = [app.authenticate, app.requirePermission(PERMISSIONS.STOCK_READ)];

  app.get('/stock', { preHandler: read }, async (req, reply) => {
    const query = parseQuery(stockLevelQuery, req.query);
    if (query.format !== 'csv') return service.listStockLevels(query);

    const rows = await service.listStockLevels({
      ...query,
      page: 1,
      pageSize: CSV_EXPORT_MAX_ROWS,
    });
    return sendCsv(reply, 'stock-levels.csv', rows.data, STOCK_CSV);
  });

  app.get('/stock/:id', { preHandler: read }, async (req) => {
    const { id } = parseParams(idParam, req.params);
    return service.getVariantStock(id);
  });

  app.get('/ledger', { preHandler: read }, async (req, reply) => {
    const query = parseQuery(ledgerQuery, req.query);
    if (query.format !== 'csv') return service.listLedger(query);

    const rows = await service.listLedger({ ...query, page: 1, pageSize: CSV_EXPORT_MAX_ROWS });
    return sendCsv(reply, 'stock-ledger.csv', rows.data, LEDGER_CSV);
  });

  app.get('/reconcile', { preHandler: read }, async () => service.reconcile());

  app.post(
    '/adjustments',
    {
      preHandler: [
        app.authenticate,
        app.requirePermission(PERMISSIONS.STOCK_ADJUST),
        app.idempotent,
      ],
    },
    async (req, reply) => {
      const body = parseBody(createAdjustmentBody, req.body);
      const result = await service.createAdjustment(body, req.auditContext);
      return reply.status(201).send(result);
    },
  );

  app.post(
    '/receipts',
    {
      preHandler: [
        app.authenticate,
        app.requirePermission(PERMISSIONS.STOCK_RECEIVE),
        app.idempotent,
      ],
    },
    async (req, reply) => {
      const body = parseBody(createReceiptBody, req.body);
      const result = await service.createReceipt(body, req.auditContext);
      return reply.status(201).send(result);
    },
  );

  app.post(
    '/transfers',
    {
      preHandler: [
        app.authenticate,
        app.requirePermission(PERMISSIONS.STOCK_TRANSFER),
        app.idempotent,
      ],
    },
    async (req, reply) => {
      const body = parseBody(createTransferBody, req.body);
      const result = await service.createTransfer(body, req.auditContext);
      return reply.status(201).send(result);
    },
  );

  app.post(
    '/reservations',
    {
      preHandler: [
        app.authenticate,
        app.requirePermission(PERMISSIONS.STOCK_ADJUST),
        app.idempotent,
      ],
    },
    async (req, reply) => {
      const body = parseBody(createReservationBody, req.body);
      const result = await service.reserveStock(body, req.auditContext);
      return reply.status(201).send(result);
    },
  );

  app.post(
    '/reservations/:id/release',
    {
      preHandler: [
        app.authenticate,
        app.requirePermission(PERMISSIONS.STOCK_ADJUST),
        app.idempotent,
      ],
    },
    async (req) => {
      const { id } = parseParams(idParam, req.params);
      const body = parseBody(releaseReservationBody, req.body ?? {});
      return service.releaseReservation(id, body.qty, body.reason, req.auditContext);
    },
  );

  /* ---------------------------------------------------------- csv import */

  app.get('/stock/import/template', { preHandler: read }, async (_req, reply) =>
    reply
      .header('Content-Type', 'text/csv; charset=utf-8')
      .header('Content-Disposition', attachmentFilename('stock-import-template.csv'))
      .send(STOCK_IMPORT_TEMPLATE),
  );

  /**
   * Bulk opening balances, corrections and receipts. Every row becomes a
   * movement through applyMovements(), so every row lands in the ledger.
   *
   * Every mode is at least a correction, so STOCK_ADJUST is required up front.
   * Receiving additionally moves the weighted average, so `mode: receive` also
   * requires STOCK_RECEIVE — checked in the handler, because the mode is in the
   * body rather than the route.
   */
  app.post(
    '/stock/import',
    {
      preHandler: [
        app.authenticate,
        app.requirePermission(PERMISSIONS.STOCK_ADJUST),
        app.idempotent,
      ],
    },
    async (req) => {
      const body = parseBody(importStockBody, req.body);
      // The mode is in the body, so this one check cannot live in the
      // preHandler chain with the rest.
      if (body.mode === 'receive' && !req.user!.permissions.has(PERMISSIONS.STOCK_RECEIVE)) {
        throw new ForbiddenError(`Missing permission: ${PERMISSIONS.STOCK_RECEIVE}`, {
          required: PERMISSIONS.STOCK_RECEIVE,
        });
      }
      return importStock(body, req.auditContext);
    },
  );

  const refQuery = z.object({
    refType: z.string().trim().min(1).max(40),
    refId: z.string().trim().min(1).max(64),
  });

  app.get('/reservations', { preHandler: read }, async (req) => {
    const { refType, refId } = parseQuery(refQuery, req.query);
    return service.listReservationsByRef(refType, refId);
  });
}

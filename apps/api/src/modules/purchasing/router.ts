import type { FastifyInstance } from 'fastify';
import {
  PERMISSIONS,
  cancelPurchaseOrderBody,
  createGoodsReceiptBody,
  createPurchaseOrderBody,
  createSupplierVariantBody,
  goodsReceiptQuery,
  idParam,
  purchaseOrderQuery,
  supplierVariantQuery,
  updatePurchaseOrderBody,
  updateSupplierVariantBody,
} from '@inventory/shared';
import { parseBody, parseParams, parseQuery } from '../../lib/validate';
import * as service from './service';

/** HTTP only. Zod schema plus a permission on every route. */
export default async function purchasingRouter(app: FastifyInstance): Promise<void> {
  const read = [app.authenticate, app.requirePermission(PERMISSIONS.PURCHASING_READ)];
  const write = [
    app.authenticate,
    app.requirePermission(PERMISSIONS.PURCHASING_WRITE),
    app.idempotent,
  ];
  /**
   * Receiving is a warehouse action, not a purchasing one — the people booking
   * deliveries in are not the people raising orders, so it keys off stock:receive.
   */
  const receive = [
    app.authenticate,
    app.requirePermission(PERMISSIONS.STOCK_RECEIVE),
    app.idempotent,
  ];

  /* ----------------------------------------------------- supplier variants */

  app.get('/supplier-variants', { preHandler: read }, async (req) =>
    service.listSupplierVariants(parseQuery(supplierVariantQuery, req.query)),
  );

  app.post('/supplier-variants', { preHandler: write }, async (req, reply) => {
    const body = parseBody(createSupplierVariantBody, req.body);
    const created = await service.createSupplierVariant(body, req.auditContext);
    return reply.status(201).send(created);
  });

  app.patch('/supplier-variants/:id', { preHandler: write }, async (req) => {
    const { id } = parseParams(idParam, req.params);
    const body = parseBody(updateSupplierVariantBody, req.body);
    return service.updateSupplierVariant(id, body, req.auditContext);
  });

  /* ------------------------------------------------------- purchase orders */

  app.get('/purchase-orders', { preHandler: read }, async (req) =>
    service.listPurchaseOrders(parseQuery(purchaseOrderQuery, req.query)),
  );

  app.get('/purchase-orders/:id', { preHandler: read }, async (req) => {
    const { id } = parseParams(idParam, req.params);
    return service.getPurchaseOrder(id);
  });

  app.post('/purchase-orders', { preHandler: write }, async (req, reply) => {
    const body = parseBody(createPurchaseOrderBody, req.body);
    const created = await service.createPurchaseOrder(body, req.auditContext);
    return reply.status(201).send(created);
  });

  app.patch('/purchase-orders/:id', { preHandler: write }, async (req) => {
    const { id } = parseParams(idParam, req.params);
    const body = parseBody(updatePurchaseOrderBody, req.body);
    return service.updatePurchaseOrder(id, body, req.auditContext);
  });

  /** Issuing increments in_transit for every outstanding line. */
  app.post('/purchase-orders/:id/issue', { preHandler: write }, async (req) => {
    const { id } = parseParams(idParam, req.params);
    return service.issuePurchaseOrder(id, req.auditContext);
  });

  /** Cancelling releases whatever is still in transit. */
  app.post('/purchase-orders/:id/cancel', { preHandler: write }, async (req) => {
    const { id } = parseParams(idParam, req.params);
    const body = parseBody(cancelPurchaseOrderBody, req.body);
    return service.cancelPurchaseOrder(id, body.reason, req.auditContext);
  });

  /* -------------------------------------------------------- goods receipts */

  app.post('/purchase-orders/:id/receipts', { preHandler: receive }, async (req, reply) => {
    const { id } = parseParams(idParam, req.params);
    const body = parseBody(createGoodsReceiptBody, req.body);
    const created = await service.createGoodsReceipt(id, body, req.auditContext);
    return reply.status(201).send(created);
  });

  app.get('/goods-receipts', { preHandler: read }, async (req) =>
    service.listGoodsReceipts(parseQuery(goodsReceiptQuery, req.query)),
  );

  app.get('/goods-receipts/:id', { preHandler: read }, async (req) => {
    const { id } = parseParams(idParam, req.params);
    return service.getGoodsReceipt(id);
  });
}

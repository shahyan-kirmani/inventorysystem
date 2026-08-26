import type { FastifyInstance } from 'fastify';
import type { OrderListItem } from '@inventory/shared';
import {
  CSV_EXPORT_MAX_ROWS,
  PERMISSIONS,
  cancelOrderBody,
  cancelOrderLinesBody,
  createOrderBody,
  createReturnBody,
  createShipmentBody,
  idParam,
  markDeliveredBody,
  orderQuery,
  returnQuery,
  shipmentQuery,
  updateOrderBody,
} from '@inventory/shared';
import { parseBody, parseParams, parseQuery } from '../../lib/validate';
import { sendCsv, type CsvColumn } from '../../lib/csv';
import * as dispatchService from './dispatch.service';
import * as returnsService from './returns.service';
import * as service from './service';

/**
 * Export columns. Money stays as the decimal string the API returns — never
 * reformatted into a float on the way to a spreadsheet.
 */
const ORDER_CSV: CsvColumn<OrderListItem>[] = [
  { header: 'order_number', value: (r) => r.orderNumber },
  { header: 'platform', value: (r) => r.platformCode },
  { header: 'external_order_id', value: (r) => r.externalOrderId },
  { header: 'status', value: (r) => r.status },
  { header: 'warehouse', value: (r) => r.warehouseCode },
  { header: 'customer', value: (r) => r.customerName },
  { header: 'currency', value: (r) => r.currency },
  { header: 'order_gross', value: (r) => r.orderGross },
  { header: 'discounts', value: (r) => r.discounts },
  { header: 'shipping_charged', value: (r) => r.shippingCharged },
  { header: 'tax_charged', value: (r) => r.taxCharged },
  { header: 'total_cogs', value: (r) => r.totalCogs },
  { header: 'qty_ordered', value: (r) => r.totalOrdered },
  { header: 'qty_dispatched', value: (r) => r.totalDispatched },
  { header: 'qty_cancelled', value: (r) => r.totalCancelled },
  { header: 'qty_returned', value: (r) => r.totalReturned },
  { header: 'placed_at', value: (r) => r.placedAt },
  { header: 'dispatched_at', value: (r) => r.dispatchedAt },
  { header: 'delivered_at', value: (r) => r.deliveredAt },
  { header: 'cancelled_at', value: (r) => r.cancelledAt },
];

/** HTTP only. Zod schema plus a permission on every route. */
export default async function ordersRouter(app: FastifyInstance): Promise<void> {
  const read = [app.authenticate, app.requirePermission(PERMISSIONS.ORDER_READ)];
  const write = [app.authenticate, app.requirePermission(PERMISSIONS.ORDER_WRITE), app.idempotent];
  const cancel = [
    app.authenticate,
    app.requirePermission(PERMISSIONS.ORDER_CANCEL),
    app.idempotent,
  ];

  app.get('/orders', { preHandler: read }, async (req, reply) => {
    const query = parseQuery(orderQuery, req.query);
    if (query.format !== 'csv') return service.listOrders(query);

    const rows = await service.listOrders({ ...query, page: 1, pageSize: CSV_EXPORT_MAX_ROWS });
    return sendCsv(reply, 'orders.csv', rows.data, ORDER_CSV);
  });

  app.get('/orders/:id', { preHandler: read }, async (req) => {
    const { id } = parseParams(idParam, req.params);
    return service.getOrder(id);
  });

  app.post('/orders', { preHandler: write }, async (req, reply) => {
    const body = parseBody(createOrderBody, req.body);
    const created = await service.createOrder(body, req.auditContext);
    return reply.status(201).send(created);
  });

  app.patch('/orders/:id', { preHandler: write }, async (req) => {
    const { id } = parseParams(idParam, req.params);
    const body = parseBody(updateOrderBody, req.body);
    return service.updateOrder(id, body, req.auditContext);
  });

  /** Reserves the ordered quantity. on_hand is untouched; available falls. */
  app.post('/orders/:id/confirm', { preHandler: write }, async (req) => {
    const { id } = parseParams(idParam, req.params);
    return service.confirmOrder(id, req.auditContext);
  });

  /** Releases whatever is still reserved. Dispatched units are not reversed. */
  app.post('/orders/:id/cancel', { preHandler: cancel }, async (req) => {
    const { id } = parseParams(idParam, req.params);
    const body = parseBody(cancelOrderBody, req.body);
    return service.cancelOrder(id, body.reason, req.auditContext);
  });

  /** Cancels specific quantities on specific lines, releasing exactly that much. */
  app.post('/orders/:id/cancel-lines', { preHandler: cancel }, async (req) => {
    const { id } = parseParams(idParam, req.params);
    const body = parseBody(cancelOrderLinesBody, req.body);
    return returnsService.cancelOrderLines(id, body.lines, body.reason, req.auditContext);
  });

  /* ------------------------------------------------------------- shipments */

  /**
   * Dispatching is a warehouse action, so it keys off order:dispatch rather
   * than order:write — pickers ship parcels, they do not raise orders.
   */
  const dispatch = [
    app.authenticate,
    app.requirePermission(PERMISSIONS.ORDER_DISPATCH),
    app.idempotent,
  ];

  app.post('/orders/:id/shipments', { preHandler: dispatch }, async (req, reply) => {
    const { id } = parseParams(idParam, req.params);
    const body = parseBody(createShipmentBody, req.body);
    const created = await dispatchService.createShipment(id, body, req.auditContext);
    return reply.status(201).send(created);
  });

  app.get('/shipments', { preHandler: read }, async (req) =>
    dispatchService.listShipments(parseQuery(shipmentQuery, req.query)),
  );

  app.get('/shipments/:id', { preHandler: read }, async (req) => {
    const { id } = parseParams(idParam, req.params);
    return dispatchService.getShipment(id);
  });

  app.post('/shipments/:id/delivered', { preHandler: dispatch }, async (req) => {
    const { id } = parseParams(idParam, req.params);
    const body = parseBody(markDeliveredBody, req.body ?? {});
    return dispatchService.markDelivered(id, body.deliveredAt, req.auditContext);
  });

  /* --------------------------------------------------------------- returns */

  /** Booking a return in is a warehouse action, like receiving a delivery. */
  const handleReturn = [
    app.authenticate,
    app.requirePermission(PERMISSIONS.ORDER_RETURN),
    app.idempotent,
  ];

  app.post('/orders/:id/returns', { preHandler: handleReturn }, async (req, reply) => {
    const { id } = parseParams(idParam, req.params);
    const body = parseBody(createReturnBody, req.body);
    const created = await returnsService.createReturn(id, body, req.auditContext);
    return reply.status(201).send(created);
  });

  app.get('/returns', { preHandler: read }, async (req) =>
    returnsService.listReturns(parseQuery(returnQuery, req.query)),
  );

  app.get('/returns/:id', { preHandler: read }, async (req) => {
    const { id } = parseParams(idParam, req.params);
    return returnsService.getReturn(id);
  });
}

import { z } from 'zod';
import { exportFormat, moneyString, paginationQuery } from './common';

export const ORDER_STATUSES = [
  'draft',
  'confirmed',
  'partially_dispatched',
  'dispatched',
  'delivered',
  'partially_returned',
  'returned',
  'cancelled',
] as const;

export const orderStatus = z.enum(ORDER_STATUSES);
export type OrderStatus = z.infer<typeof orderStatus>;

export const ORDER_STATUS_LABELS: Record<OrderStatus, string> = {
  draft: 'Draft',
  confirmed: 'Confirmed',
  partially_dispatched: 'Partially dispatched',
  dispatched: 'Dispatched',
  delivered: 'Delivered',
  partially_returned: 'Partially returned',
  returned: 'Returned',
  cancelled: 'Cancelled',
};

/**
 * The state machine from CLAUDE.md. `delivered` can still move to a return
 * state, because returns arrive after delivery.
 */
export const ORDER_TRANSITIONS: Record<OrderStatus, readonly OrderStatus[]> = {
  draft: ['confirmed', 'cancelled'],
  confirmed: ['partially_dispatched', 'dispatched', 'cancelled'],
  partially_dispatched: ['partially_dispatched', 'dispatched', 'cancelled'],
  dispatched: ['delivered', 'partially_returned', 'returned'],
  delivered: ['partially_returned', 'returned'],
  partially_returned: ['partially_returned', 'returned', 'delivered'],
  returned: [],
  cancelled: [],
};

/** Statuses in which stock has physically left the building. */
export const DISPATCHED_STATUSES: readonly OrderStatus[] = [
  'partially_dispatched',
  'dispatched',
  'delivered',
  'partially_returned',
  'returned',
];

/* -------------------------------------------------------------- creation */

export const orderLineInput = z.object({
  variantId: z.number().int().positive(),
  qtyOrdered: z.number().int().positive(),
  /** Omit to take the price from the listing on this order's platform. */
  unitPrice: moneyString.optional(),
  listingId: z.number().int().positive().nullish(),
  lineDiscount: moneyString.optional(),
  notes: z.string().trim().max(500).nullish(),
});
export type OrderLineInput = z.infer<typeof orderLineInput>;

export const createOrderBody = z.object({
  platformId: z.number().int().positive(),
  warehouseId: z.number().int().positive(),
  externalOrderId: z.string().trim().min(1).max(100).nullish(),
  customerName: z.string().trim().max(200).nullish(),
  customerEmail: z.string().trim().email().max(255).nullish(),
  shippingAddress: z.string().trim().max(1000).nullish(),
  shippingCountry: z.string().trim().length(2).toUpperCase().nullish(),
  currency: z.string().trim().length(3).toUpperCase().optional(),
  discounts: moneyString.optional(),
  shippingCharged: moneyString.optional(),
  taxCharged: moneyString.optional(),
  placedAt: z.string().datetime({ offset: true }).nullish(),
  notes: z.string().trim().max(2000).nullish(),
  lines: z.array(orderLineInput).min(1).max(500),
  /** Confirm immediately on creation, reserving stock in the same transaction. */
  confirm: z.boolean().default(false),
});
export type CreateOrderBody = z.infer<typeof createOrderBody>;

/** Only a draft may be edited; supplied lines REPLACE the existing set. */
export const updateOrderBody = z
  .object({
    warehouseId: z.number().int().positive().optional(),
    externalOrderId: z.string().trim().min(1).max(100).nullish(),
    customerName: z.string().trim().max(200).nullish(),
    customerEmail: z.string().trim().email().max(255).nullish(),
    shippingAddress: z.string().trim().max(1000).nullish(),
    shippingCountry: z.string().trim().length(2).toUpperCase().nullish(),
    discounts: moneyString.optional(),
    shippingCharged: moneyString.optional(),
    taxCharged: moneyString.optional(),
    notes: z.string().trim().max(2000).nullish(),
    lines: z.array(orderLineInput).min(1).max(500).optional(),
  })
  .refine((v) => Object.keys(v).length > 0, 'no fields to update');
export type UpdateOrderBody = z.infer<typeof updateOrderBody>;

export const cancelOrderBody = z.object({
  reason: z.string().trim().min(3).max(500),
});
export type CancelOrderBody = z.infer<typeof cancelOrderBody>;

/* ------------------------------------------------------------- reading */

export const orderLine = z.object({
  id: z.number().int(),
  variantId: z.number().int(),
  sku: z.string(),
  productName: z.string(),
  listingId: z.number().int().nullable(),
  qtyOrdered: z.number().int(),
  qtyReserved: z.number().int(),
  qtyDispatched: z.number().int(),
  qtyCancelled: z.number().int(),
  qtyReturned: z.number().int(),
  /** qtyOrdered - qtyDispatched - qtyCancelled. Still to go out. */
  qtyOutstanding: z.number().int(),
  unitPrice: moneyString,
  lineDiscount: moneyString,
  /** Snapshotted at dispatch, never recalculated. Null before dispatch. */
  cogsUnit: moneyString.nullable(),
  lineTotal: moneyString,
  /** cogsUnit * qtyDispatched. Null until something has shipped. */
  lineCogs: moneyString.nullable(),
  notes: z.string().nullable(),
});
export type OrderLine = z.infer<typeof orderLine>;

export const order = z.object({
  id: z.number().int(),
  orderNumber: z.string(),
  platformId: z.number().int(),
  platformCode: z.string(),
  platformName: z.string(),
  externalOrderId: z.string().nullable(),
  warehouseId: z.number().int(),
  warehouseCode: z.string(),
  status: orderStatus,
  customerName: z.string().nullable(),
  customerEmail: z.string().nullable(),
  shippingAddress: z.string().nullable(),
  shippingCountry: z.string().nullable(),
  currency: z.string(),
  orderGross: moneyString,
  discounts: moneyString,
  shippingCharged: moneyString,
  taxCharged: moneyString,
  placedAt: z.string().nullable(),
  confirmedAt: z.string().nullable(),
  dispatchedAt: z.string().nullable(),
  deliveredAt: z.string().nullable(),
  cancelledAt: z.string().nullable(),
  cancelReason: z.string().nullable(),
  notes: z.string().nullable(),
  createdAt: z.string(),
  lines: z.array(orderLine),
  totalOrdered: z.number().int(),
  totalReserved: z.number().int(),
  totalDispatched: z.number().int(),
  totalCancelled: z.number().int(),
  totalReturned: z.number().int(),
  /** Cost of what has actually shipped, from the snapshotted cogs_unit. */
  totalCogs: moneyString,
});
export type Order = z.infer<typeof order>;

export const orderListItem = order.omit({ lines: true });
export type OrderListItem = z.infer<typeof orderListItem>;

export const orderQuery = paginationQuery.extend({
  status: orderStatus.optional(),
  platformId: z.coerce.number().int().positive().optional(),
  warehouseId: z.coerce.number().int().positive().optional(),
  search: z.string().trim().min(1).max(120).optional(),
  from: z.string().datetime({ offset: true }).optional(),
  to: z.string().datetime({ offset: true }).optional(),
  /** `csv` downloads the filtered rows, ignoring pagination. */
  format: exportFormat,
});
export type OrderQuery = z.infer<typeof orderQuery>;

/* ------------------------------------------------------------- shipments */

export const SHIPMENT_STATUSES = ['dispatched', 'delivered', 'lost'] as const;
export const shipmentStatus = z.enum(SHIPMENT_STATUSES);
export type ShipmentStatus = z.infer<typeof shipmentStatus>;

export const dispatchLineInput = z.object({
  orderLineId: z.number().int().positive(),
  qty: z.number().int().positive(),
});
export type DispatchLineInput = z.infer<typeof dispatchLineInput>;

export const createShipmentBody = z.object({
  lines: z.array(dispatchLineInput).min(1).max(500),
  carrier: z.string().trim().max(100).nullish(),
  trackingNumber: z.string().trim().max(120).nullish(),
  shippingCost: moneyString.nullish(),
  notes: z.string().trim().max(1000).nullish(),
});
export type CreateShipmentBody = z.infer<typeof createShipmentBody>;

export const shipmentLine = z.object({
  id: z.number().int(),
  orderLineId: z.number().int(),
  variantId: z.number().int(),
  sku: z.string(),
  qty: z.number().int(),
  /** The COGS in force when these units shipped. Never recalculated. */
  cogsUnit: moneyString,
  lineCogs: moneyString,
});
export type ShipmentLine = z.infer<typeof shipmentLine>;

export const shipment = z.object({
  id: z.number().int(),
  shipmentNumber: z.string(),
  orderId: z.number().int(),
  orderNumber: z.string(),
  warehouseId: z.number().int(),
  warehouseCode: z.string(),
  status: shipmentStatus,
  carrier: z.string().nullable(),
  trackingNumber: z.string().nullable(),
  shippingCost: moneyString.nullable(),
  correlationId: z.string(),
  notes: z.string().nullable(),
  dispatchedBy: z.number().int().nullable(),
  dispatchedByName: z.string().nullable(),
  dispatchedAt: z.string(),
  deliveredAt: z.string().nullable(),
  lines: z.array(shipmentLine),
  totalQty: z.number().int(),
  totalCogs: moneyString,
});
export type Shipment = z.infer<typeof shipment>;

export const shipmentQuery = paginationQuery.extend({
  orderId: z.coerce.number().int().positive().optional(),
  status: shipmentStatus.optional(),
});
export type ShipmentQuery = z.infer<typeof shipmentQuery>;

export const markDeliveredBody = z.object({
  deliveredAt: z.string().datetime({ offset: true }).nullish(),
});
export type MarkDeliveredBody = z.infer<typeof markDeliveredBody>;

/* --------------------------------------------------- partial cancellation */

export const cancelLineInput = z.object({
  orderLineId: z.number().int().positive(),
  qty: z.number().int().positive(),
});
export type CancelLineInput = z.infer<typeof cancelLineInput>;

export const cancelOrderLinesBody = z.object({
  lines: z.array(cancelLineInput).min(1).max(500),
  reason: z.string().trim().min(3).max(500),
});
export type CancelOrderLinesBody = z.infer<typeof cancelOrderLinesBody>;

/* ----------------------------------------------------------------- returns */

export const RETURN_CONDITIONS = ['sellable', 'damaged', 'missing'] as const;
export const returnCondition = z.enum(RETURN_CONDITIONS);
export type ReturnCondition = z.infer<typeof returnCondition>;

export const RETURN_CONDITION_LABELS: Record<ReturnCondition, string> = {
  sellable: 'Sellable — back into stock',
  damaged: 'Damaged — written off',
  missing: 'Missing — never arrived',
};

export const returnLineInput = z.object({
  orderLineId: z.number().int().positive(),
  qty: z.number().int().positive(),
  condition: returnCondition,
  refundAmount: moneyString.optional(),
  notes: z.string().trim().max(500).nullish(),
});
export type ReturnLineInput = z.infer<typeof returnLineInput>;

export const createReturnBody = z.object({
  /** Where sellable units are restocked. Defaults to the order's warehouse. */
  warehouseId: z.number().int().positive().optional(),
  reason: z.string().trim().min(3).max(500),
  customerReference: z.string().trim().max(120).nullish(),
  notes: z.string().trim().max(2000).nullish(),
  lines: z.array(returnLineInput).min(1).max(500),
});
export type CreateReturnBody = z.infer<typeof createReturnBody>;

export const returnLine = z.object({
  id: z.number().int(),
  orderLineId: z.number().int(),
  variantId: z.number().int(),
  sku: z.string(),
  qty: z.number().int(),
  condition: returnCondition,
  restocked: z.boolean(),
  refundAmount: moneyString,
  cogsUnit: moneyString.nullable(),
  notes: z.string().nullable(),
});
export type ReturnLine = z.infer<typeof returnLine>;

export const returnRecord = z.object({
  id: z.number().int(),
  rmaNumber: z.string(),
  orderId: z.number().int(),
  orderNumber: z.string(),
  warehouseId: z.number().int(),
  warehouseCode: z.string(),
  status: z.enum(['received', 'cancelled']),
  reason: z.string(),
  refundAmount: moneyString,
  correlationId: z.string(),
  customerReference: z.string().nullable(),
  notes: z.string().nullable(),
  receivedBy: z.number().int().nullable(),
  receivedByName: z.string().nullable(),
  receivedAt: z.string(),
  lines: z.array(returnLine),
  totalQty: z.number().int(),
  totalRestocked: z.number().int(),
});
export type ReturnRecord = z.infer<typeof returnRecord>;

export const returnQuery = paginationQuery.extend({
  orderId: z.coerce.number().int().positive().optional(),
  condition: returnCondition.optional(),
});
export type ReturnQuery = z.infer<typeof returnQuery>;

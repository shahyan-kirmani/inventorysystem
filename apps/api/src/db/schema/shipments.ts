import {
  index,
  int,
  mysqlEnum,
  mysqlTable,
  timestamp,
  uniqueIndex,
  varchar,
} from 'drizzle-orm/mysql-core';
import { relations } from 'drizzle-orm';
import { createdAt, money } from './columns';
import { orderLines, orders } from './orders';
import { productVariants, warehouses } from './catalog';
import { users } from './auth';

export const SHIPMENT_STATUSES = ['dispatched', 'delivered', 'lost'] as const;

/**
 * One physical parcel leaving a warehouse. An order may need several, which is
 * what makes `partially_dispatched` a real state rather than a rounding error.
 */
export const shipments = mysqlTable(
  'shipments',
  {
    id: int('id').autoincrement().primaryKey(),
    shipmentNumber: varchar('shipment_number', { length: 32 }).notNull(),
    orderId: int('order_id')
      .notNull()
      .references(() => orders.id, { onDelete: 'restrict' }),
    warehouseId: int('warehouse_id')
      .notNull()
      .references(() => warehouses.id, { onDelete: 'restrict' }),
    status: mysqlEnum('status', SHIPMENT_STATUSES).notNull().default('dispatched'),
    carrier: varchar('carrier', { length: 100 }),
    trackingNumber: varchar('tracking_number', { length: 120 }),
    /** What was charged to ship it, for contribution reporting. */
    shippingCost: money('shipping_cost'),
    /** Ties every stock_ledger row written by this dispatch back to it. */
    correlationId: varchar('correlation_id', { length: 36 }).notNull(),
    notes: varchar('notes', { length: 1000 }),
    dispatchedBy: int('dispatched_by').references(() => users.id, { onDelete: 'restrict' }),
    dispatchedAt: createdAt(),
    deliveredAt: timestamp('delivered_at', { mode: 'string', fsp: 3 }),
  },
  (t) => [
    uniqueIndex('shipments_number_uq').on(t.shipmentNumber),
    index('shipments_order_idx').on(t.orderId),
    index('shipments_correlation_idx').on(t.correlationId),
    index('shipments_tracking_idx').on(t.trackingNumber),
  ],
);

/**
 * `cogs_unit` is copied here as well as onto the order line, so a shipment can
 * be costed on its own without re-deriving anything.
 */
export const shipmentLines = mysqlTable(
  'shipment_lines',
  {
    id: int('id').autoincrement().primaryKey(),
    shipmentId: int('shipment_id')
      .notNull()
      .references(() => shipments.id, { onDelete: 'restrict' }),
    orderLineId: int('order_line_id')
      .notNull()
      .references(() => orderLines.id, { onDelete: 'restrict' }),
    variantId: int('variant_id')
      .notNull()
      .references(() => productVariants.id, { onDelete: 'restrict' }),
    qty: int('qty').notNull(),
    /** The COGS in force when these units shipped. Never recalculated. */
    cogsUnit: money('cogs_unit').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    index('shipment_lines_shipment_idx').on(t.shipmentId),
    index('shipment_lines_order_line_idx').on(t.orderLineId),
  ],
);

export const shipmentsRelations = relations(shipments, ({ one, many }) => ({
  order: one(orders, { fields: [shipments.orderId], references: [orders.id] }),
  warehouse: one(warehouses, { fields: [shipments.warehouseId], references: [warehouses.id] }),
  lines: many(shipmentLines),
}));

export const shipmentLinesRelations = relations(shipmentLines, ({ one }) => ({
  shipment: one(shipments, { fields: [shipmentLines.shipmentId], references: [shipments.id] }),
  orderLine: one(orderLines, {
    fields: [shipmentLines.orderLineId],
    references: [orderLines.id],
  }),
}));

import {
  boolean,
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

/**
 * How a returned unit came back, and what it means for stock:
 *
 *   sellable  goes back into on_hand and can be sold again
 *   damaged   physically returned but scrapped — no net on-hand change
 *   missing   never actually arrived; refunded but nothing came back
 */
export const RETURN_CONDITIONS = ['sellable', 'damaged', 'missing'] as const;

export const RETURN_STATUSES = ['received', 'cancelled'] as const;

/**
 * An RMA against an original order. `warehouse_id` is where sellable units are
 * restocked, which need not be the warehouse the order shipped from.
 */
export const returns = mysqlTable(
  'returns',
  {
    id: int('id').autoincrement().primaryKey(),
    rmaNumber: varchar('rma_number', { length: 32 }).notNull(),
    orderId: int('order_id')
      .notNull()
      .references(() => orders.id, { onDelete: 'restrict' }),
    /** Where sellable units land. */
    warehouseId: int('warehouse_id')
      .notNull()
      .references(() => warehouses.id, { onDelete: 'restrict' }),
    status: mysqlEnum('status', RETURN_STATUSES).notNull().default('received'),
    reason: varchar('reason', { length: 500 }).notNull(),
    /** What was refunded to the customer for this return, in the order currency. */
    refundAmount: money('refund_amount').notNull().default('0.0000'),
    /** Ties every stock_ledger row written by this return back to it. */
    correlationId: varchar('correlation_id', { length: 36 }).notNull(),
    customerReference: varchar('customer_reference', { length: 120 }),
    notes: varchar('notes', { length: 2000 }),
    receivedBy: int('received_by').references(() => users.id, { onDelete: 'restrict' }),
    receivedAt: createdAt(),
    closedAt: timestamp('closed_at', { mode: 'string', fsp: 3 }),
  },
  (t) => [
    uniqueIndex('returns_rma_uq').on(t.rmaNumber),
    index('returns_order_idx').on(t.orderId),
    index('returns_correlation_idx').on(t.correlationId),
  ],
);

/**
 * `order_line_id` is the link back to what was originally sold — the acceptance
 * criterion requires the return ledger row's ref to point at it.
 */
export const returnLines = mysqlTable(
  'return_lines',
  {
    id: int('id').autoincrement().primaryKey(),
    returnId: int('return_id')
      .notNull()
      .references(() => returns.id, { onDelete: 'restrict' }),
    orderLineId: int('order_line_id')
      .notNull()
      .references(() => orderLines.id, { onDelete: 'restrict' }),
    variantId: int('variant_id')
      .notNull()
      .references(() => productVariants.id, { onDelete: 'restrict' }),
    qty: int('qty').notNull(),
    condition: mysqlEnum('condition', RETURN_CONDITIONS).notNull(),
    /** True only for sellable units that went back into stock. */
    restocked: boolean('restocked').notNull().default(false),
    /** Per-line refund; the header amount is the sum of these. */
    refundAmount: money('refund_amount').notNull().default('0.0000'),
    /** The COGS the units originally shipped at, copied for contribution maths. */
    cogsUnit: money('cogs_unit'),
    notes: varchar('notes', { length: 500 }),
    createdAt: createdAt(),
  },
  (t) => [
    index('return_lines_return_idx').on(t.returnId),
    index('return_lines_order_line_idx').on(t.orderLineId),
    index('return_lines_variant_idx').on(t.variantId),
  ],
);

export const returnsRelations = relations(returns, ({ one, many }) => ({
  order: one(orders, { fields: [returns.orderId], references: [orders.id] }),
  warehouse: one(warehouses, { fields: [returns.warehouseId], references: [warehouses.id] }),
  lines: many(returnLines),
}));

export const returnLinesRelations = relations(returnLines, ({ one }) => ({
  return: one(returns, { fields: [returnLines.returnId], references: [returns.id] }),
  orderLine: one(orderLines, {
    fields: [returnLines.orderLineId],
    references: [orderLines.id],
  }),
}));

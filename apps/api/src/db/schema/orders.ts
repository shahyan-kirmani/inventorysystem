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
import { createdAt, money, updatedAt } from './columns';
import { listings, platforms } from './platforms';
import { productVariants, warehouses } from './catalog';
import { users } from './auth';

/**
 * The order state machine from CLAUDE.md:
 *
 *   draft -> confirmed -> partially_dispatched -> dispatched -> delivered
 *
 * `cancelled` is reachable from draft, confirmed and partially_dispatched.
 * `returned` / `partially_returned` are reachable after dispatch.
 */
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

export const orders = mysqlTable(
  'orders',
  {
    id: int('id').autoincrement().primaryKey(),
    orderNumber: varchar('order_number', { length: 32 }).notNull(),
    platformId: int('platform_id')
      .notNull()
      .references(() => platforms.id, { onDelete: 'restrict' }),
    /** The marketplace's own id. Settlement (phase 9) matches on this. */
    externalOrderId: varchar('external_order_id', { length: 100 }),
    /** Where the stock is reserved from and dispatched out of. */
    warehouseId: int('warehouse_id')
      .notNull()
      .references(() => warehouses.id, { onDelete: 'restrict' }),
    status: mysqlEnum('status', ORDER_STATUSES).notNull().default('draft'),

    customerName: varchar('customer_name', { length: 200 }),
    customerEmail: varchar('customer_email', { length: 255 }),
    shippingAddress: varchar('shipping_address', { length: 1000 }),
    shippingCountry: varchar('shipping_country', { length: 2 }),

    currency: varchar('currency', { length: 3 }).notNull().default('GBP'),
    /**
     * Header money. Line totals roll up into `orderGross`; the rest are
     * order-level and feed the settlement formula in CLAUDE.md:
     *   estimated_settlement = order_gross - discounts + shipping_charged - sum(fees)
     */
    orderGross: money('order_gross').notNull().default('0.0000'),
    discounts: money('discounts').notNull().default('0.0000'),
    shippingCharged: money('shipping_charged').notNull().default('0.0000'),
    taxCharged: money('tax_charged').notNull().default('0.0000'),

    placedAt: timestamp('placed_at', { mode: 'string', fsp: 3 }),
    confirmedAt: timestamp('confirmed_at', { mode: 'string', fsp: 3 }),
    dispatchedAt: timestamp('dispatched_at', { mode: 'string', fsp: 3 }),
    deliveredAt: timestamp('delivered_at', { mode: 'string', fsp: 3 }),
    cancelledAt: timestamp('cancelled_at', { mode: 'string', fsp: 3 }),
    cancelReason: varchar('cancel_reason', { length: 500 }),

    notes: varchar('notes', { length: 2000 }),
    createdBy: int('created_by').references(() => users.id, { onDelete: 'restrict' }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('orders_number_uq').on(t.orderNumber),
    // One external id per platform: re-importing a marketplace order must not
    // create a duplicate. NULLs are permitted many times over for manual orders.
    uniqueIndex('orders_platform_external_uq').on(t.platformId, t.externalOrderId),
    index('orders_status_idx').on(t.status),
    index('orders_platform_idx').on(t.platformId),
    index('orders_placed_idx').on(t.placedAt),
    index('orders_warehouse_idx').on(t.warehouseId),
  ],
);

/**
 * The five quantity columns are the whole accounting of a line:
 *
 *   qty_dispatched + qty_cancelled <= qty_ordered   (always)
 *   qty_returned                   <= qty_dispatched (always)
 *
 * `cogs_unit` is snapshotted from stock_items.avg_unit_cost at DISPATCH and is
 * never recalculated (hard rule 8). A later receipt that moves the average must
 * not change what this order cost.
 */
export const orderLines = mysqlTable(
  'order_lines',
  {
    id: int('id').autoincrement().primaryKey(),
    orderId: int('order_id')
      .notNull()
      .references(() => orders.id, { onDelete: 'restrict' }),
    variantId: int('variant_id')
      .notNull()
      .references(() => productVariants.id, { onDelete: 'restrict' }),
    /** Which listing was sold, when the order came from a platform. */
    listingId: int('listing_id').references(() => listings.id, { onDelete: 'restrict' }),

    qtyOrdered: int('qty_ordered').notNull(),
    qtyReserved: int('qty_reserved').notNull().default(0),
    qtyDispatched: int('qty_dispatched').notNull().default(0),
    qtyCancelled: int('qty_cancelled').notNull().default(0),
    qtyReturned: int('qty_returned').notNull().default(0),

    unitPrice: money('unit_price').notNull(),
    lineDiscount: money('line_discount').notNull().default('0.0000'),
    /** Snapshotted at dispatch. Null until then, and immutable afterwards. */
    cogsUnit: money('cogs_unit'),

    notes: varchar('notes', { length: 500 }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('order_lines_order_idx').on(t.orderId),
    index('order_lines_variant_idx').on(t.variantId),
    index('order_lines_listing_idx').on(t.listingId),
  ],
);

export const ordersRelations = relations(orders, ({ one, many }) => ({
  platform: one(platforms, { fields: [orders.platformId], references: [platforms.id] }),
  warehouse: one(warehouses, { fields: [orders.warehouseId], references: [warehouses.id] }),
  lines: many(orderLines),
}));

export const orderLinesRelations = relations(orderLines, ({ one }) => ({
  order: one(orders, { fields: [orderLines.orderId], references: [orders.id] }),
  variant: one(productVariants, {
    fields: [orderLines.variantId],
    references: [productVariants.id],
  }),
  listing: one(listings, { fields: [orderLines.listingId], references: [listings.id] }),
}));

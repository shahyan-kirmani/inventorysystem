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
import { productVariants, warehouses } from './catalog';
import { users } from './auth';

/**
 * Every kind of stock movement the system can record. The order matters only for
 * readability — the ledger stores the name, never the position.
 *
 * From CLAUDE.md's order state machine:
 *   confirm    -> reservation     dispatch  -> sale
 *   cancel     -> release         return    -> return / write_off
 */
export const MOVEMENT_TYPES = [
  'receipt',
  'adjustment',
  'reservation',
  'release',
  'sale',
  'return',
  'write_off',
  'transfer_out',
  'transfer_in',
  'in_transit_add',
  'in_transit_remove',
] as const;

/**
 * One row per (variant, warehouse). This is the only table that carries current
 * quantities, and nothing writes to it except applyMovements().
 *
 *   available = on_hand - reserved
 *   projected = on_hand - reserved + in_transit
 */
export const stockItems = mysqlTable(
  'stock_items',
  {
    id: int('id').autoincrement().primaryKey(),
    variantId: int('variant_id')
      .notNull()
      .references(() => productVariants.id, { onDelete: 'restrict' }),
    warehouseId: int('warehouse_id')
      .notNull()
      .references(() => warehouses.id, { onDelete: 'restrict' }),
    onHand: int('on_hand').notNull().default(0),
    reserved: int('reserved').notNull().default(0),
    inTransit: int('in_transit').notNull().default(0),
    /** Moving average, recalculated on receipts only. Never on sales. */
    avgUnitCost: money('avg_unit_cost').notNull().default('0.0000'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('stock_items_variant_warehouse_uq').on(t.variantId, t.warehouseId),
    index('stock_items_warehouse_idx').on(t.warehouseId),
  ],
);

/**
 * Hard rule 3: append-only. No UPDATE, no DELETE, ever. A correction is a new
 * row with a reversal reason.
 *
 * `on_hand_after` / `reserved_after` / `in_transit_after` snapshot the state the
 * movement produced, so the ledger can be audited without replaying it, and
 * re-summing `qty_delta` for a variant must equal stock_items.on_hand.
 *
 * `correlation_id` groups rows written by one applyMovements() call — both legs
 * of a transfer, or every line of a receipt.
 */
export const stockLedger = mysqlTable(
  'stock_ledger',
  {
    id: int('id').autoincrement().primaryKey(),
    variantId: int('variant_id')
      .notNull()
      .references(() => productVariants.id, { onDelete: 'restrict' }),
    warehouseId: int('warehouse_id')
      .notNull()
      .references(() => warehouses.id, { onDelete: 'restrict' }),
    movementType: mysqlEnum('movement_type', MOVEMENT_TYPES).notNull(),

    qtyDelta: int('qty_delta').notNull().default(0),
    reservedDelta: int('reserved_delta').notNull().default(0),
    inTransitDelta: int('in_transit_delta').notNull().default(0),

    onHandAfter: int('on_hand_after').notNull(),
    reservedAfter: int('reserved_after').notNull(),
    inTransitAfter: int('in_transit_after').notNull(),

    /** Set on receipts. The cost the units arrived at. */
    unitCost: money('unit_cost'),
    /** The moving average this movement left behind. */
    avgUnitCostAfter: money('avg_unit_cost_after').notNull(),

    refType: varchar('ref_type', { length: 40 }),
    refId: varchar('ref_id', { length: 64 }),
    reason: varchar('reason', { length: 500 }),
    correlationId: varchar('correlation_id', { length: 36 }).notNull(),

    userId: int('user_id').references(() => users.id, { onDelete: 'restrict' }),
    createdAt: createdAt(),
  },
  (t) => [
    index('stock_ledger_variant_idx').on(t.variantId, t.warehouseId, t.id),
    index('stock_ledger_ref_idx').on(t.refType, t.refId),
    index('stock_ledger_correlation_idx').on(t.correlationId),
    index('stock_ledger_created_idx').on(t.createdAt),
    index('stock_ledger_type_idx').on(t.movementType),
  ],
);

/**
 * Open reservations, so a release knows what it is releasing and against what.
 * The authoritative reserved quantity lives on stock_items; this table records
 * who holds it. Orders (phase 6) point at these through ref_type/ref_id.
 */
export const stockReservations = mysqlTable(
  'stock_reservations',
  {
    id: int('id').autoincrement().primaryKey(),
    variantId: int('variant_id')
      .notNull()
      .references(() => productVariants.id, { onDelete: 'restrict' }),
    warehouseId: int('warehouse_id')
      .notNull()
      .references(() => warehouses.id, { onDelete: 'restrict' }),
    qty: int('qty').notNull(),
    qtyReleased: int('qty_released').notNull().default(0),
    qtyConsumed: int('qty_consumed').notNull().default(0),
    status: mysqlEnum('status', ['active', 'partially_released', 'released', 'consumed'])
      .notNull()
      .default('active'),
    refType: varchar('ref_type', { length: 40 }).notNull(),
    refId: varchar('ref_id', { length: 64 }).notNull(),
    userId: int('user_id').references(() => users.id, { onDelete: 'restrict' }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    closedAt: timestamp('closed_at', { mode: 'string', fsp: 3 }),
  },
  (t) => [
    index('stock_reservations_ref_idx').on(t.refType, t.refId),
    index('stock_reservations_variant_idx').on(t.variantId, t.warehouseId),
    index('stock_reservations_status_idx').on(t.status),
  ],
);

export const stockItemsRelations = relations(stockItems, ({ one }) => ({
  variant: one(productVariants, {
    fields: [stockItems.variantId],
    references: [productVariants.id],
  }),
  warehouse: one(warehouses, {
    fields: [stockItems.warehouseId],
    references: [warehouses.id],
  }),
}));

export const stockLedgerRelations = relations(stockLedger, ({ one }) => ({
  variant: one(productVariants, {
    fields: [stockLedger.variantId],
    references: [productVariants.id],
  }),
  warehouse: one(warehouses, {
    fields: [stockLedger.warehouseId],
    references: [warehouses.id],
  }),
  user: one(users, { fields: [stockLedger.userId], references: [users.id] }),
}));

export const stockReservationsRelations = relations(stockReservations, ({ one }) => ({
  variant: one(productVariants, {
    fields: [stockReservations.variantId],
    references: [productVariants.id],
  }),
  warehouse: one(warehouses, {
    fields: [stockReservations.warehouseId],
    references: [warehouses.id],
  }),
}));

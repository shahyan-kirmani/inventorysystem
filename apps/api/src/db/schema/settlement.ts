import {
  boolean,
  date,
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
import { orders } from './orders';
import { platforms } from './platforms';
import { users } from './auth';

export const SETTLEMENT_STATUSES = ['importing', 'imported', 'failed'] as const;

/**
 * How a settlement line relates to an order:
 *
 *   unmatched  no order found yet — sits in the queue for a human
 *   auto       matched on external_order_id during import
 *   manual     assigned by a person
 *   ignored    deliberately parked (a platform adjustment with no order)
 */
export const MATCH_STATUSES = ['unmatched', 'auto', 'manual', 'ignored'] as const;

/** One statement file from one platform. */
export const settlements = mysqlTable(
  'settlements',
  {
    id: int('id').autoincrement().primaryKey(),
    reference: varchar('reference', { length: 64 }).notNull(),
    platformId: int('platform_id')
      .notNull()
      .references(() => platforms.id, { onDelete: 'restrict' }),
    status: mysqlEnum('status', SETTLEMENT_STATUSES).notNull().default('importing'),
    /** The payout window the statement covers. */
    periodStart: date('period_start', { mode: 'string' }),
    periodEnd: date('period_end', { mode: 'string' }),
    /** What the platform says it paid, from the statement itself. */
    statedTotal: money('stated_total'),
    /** What the imported lines actually add up to. */
    importedTotal: money('imported_total').notNull().default('0.0000'),
    currency: varchar('currency', { length: 3 }).notNull().default('GBP'),
    fileName: varchar('file_name', { length: 255 }),
    rowCount: int('row_count').notNull().default(0),
    matchedCount: int('matched_count').notNull().default(0),
    notes: varchar('notes', { length: 2000 }),
    importedBy: int('imported_by').references(() => users.id, { onDelete: 'restrict' }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('settlements_reference_uq').on(t.platformId, t.reference),
    index('settlements_platform_idx').on(t.platformId),
    index('settlements_period_idx').on(t.periodStart),
  ],
);

/**
 * One row of a statement. Deliberately NOT unique on external_order_id: a single
 * order may receive several lines across different statements, and a refund may
 * settle weeks after the sale.
 */
export const settlementLines = mysqlTable(
  'settlement_lines',
  {
    id: int('id').autoincrement().primaryKey(),
    settlementId: int('settlement_id')
      .notNull()
      .references(() => settlements.id, { onDelete: 'restrict' }),
    /** The platform's order id as it appeared in the file. */
    externalOrderId: varchar('external_order_id', { length: 100 }),
    /** Free-text row type from the file: sale, refund, adjustment, fee... */
    lineType: varchar('line_type', { length: 40 }),
    description: varchar('description', { length: 500 }),

    grossAmount: money('gross_amount').notNull().default('0.0000'),
    feeAmount: money('fee_amount').notNull().default('0.0000'),
    /** What the platform actually paid for this row. The number that matters. */
    netAmount: money('net_amount').notNull(),
    currency: varchar('currency', { length: 3 }).notNull().default('GBP'),
    postedAt: date('posted_at', { mode: 'string' }),

    matchStatus: mysqlEnum('match_status', MATCH_STATUSES).notNull().default('unmatched'),
    orderId: int('order_id').references(() => orders.id, { onDelete: 'restrict' }),
    matchedBy: int('matched_by').references(() => users.id, { onDelete: 'restrict' }),
    matchedAt: timestamp('matched_at', { mode: 'string', fsp: 3 }),
    matchNote: varchar('match_note', { length: 500 }),

    /** The raw CSV row, kept so a mapping mistake can be diagnosed later. */
    rawRow: varchar('raw_row', { length: 2000 }),
    rowNumber: int('row_number'),
    createdAt: createdAt(),
  },
  (t) => [
    index('settlement_lines_settlement_idx').on(t.settlementId),
    index('settlement_lines_external_idx').on(t.externalOrderId),
    index('settlement_lines_order_idx').on(t.orderId),
    index('settlement_lines_status_idx').on(t.matchStatus),
  ],
);

/**
 * The reconciliation verdict for one order, recomputed whenever settlement lines
 * are attached to or detached from it.
 *
 * `variance = actual_settlement - estimated_settlement`. A variance beyond the
 * configured tolerance is flagged rather than silently accepted.
 */
export const orderSettlement = mysqlTable(
  'order_settlement',
  {
    id: int('id').autoincrement().primaryKey(),
    orderId: int('order_id')
      .notNull()
      .references(() => orders.id, { onDelete: 'restrict' }),
    /** Frozen at compute time from order_fees. */
    estimatedSettlement: money('estimated_settlement').notNull(),
    /** Sum of every settlement line attached to this order. */
    actualSettlement: money('actual_settlement').notNull(),
    variance: money('variance').notNull(),
    withinTolerance: boolean('within_tolerance').notNull().default(true),
    lineCount: int('line_count').notNull().default(0),
    /** COGS of what shipped, and the resulting contribution. */
    totalCogs: money('total_cogs').notNull().default('0.0000'),
    contribution: money('contribution').notNull().default('0.0000'),
    currency: varchar('currency', { length: 3 }).notNull().default('GBP'),
    lastReconciledAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('order_settlement_order_uq').on(t.orderId),
    index('order_settlement_variance_idx').on(t.withinTolerance),
  ],
);

export const settlementsRelations = relations(settlements, ({ one, many }) => ({
  platform: one(platforms, { fields: [settlements.platformId], references: [platforms.id] }),
  lines: many(settlementLines),
}));

export const settlementLinesRelations = relations(settlementLines, ({ one }) => ({
  settlement: one(settlements, {
    fields: [settlementLines.settlementId],
    references: [settlements.id],
  }),
  order: one(orders, { fields: [settlementLines.orderId], references: [orders.id] }),
}));

export const orderSettlementRelations = relations(orderSettlement, ({ one }) => ({
  order: one(orders, { fields: [orderSettlement.orderId], references: [orders.id] }),
}));

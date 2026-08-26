import {
  boolean,
  index,
  int,
  mysqlEnum,
  mysqlTable,
  smallint,
  timestamp,
  uniqueIndex,
  varchar,
} from 'drizzle-orm/mysql-core';
import { relations } from 'drizzle-orm';
import { createdAt, updatedAt } from './columns';
import { productVariants, warehouses } from './catalog';
import { users } from './auth';

/**
 * Per (variant, warehouse) replenishment policy.
 *
 * `reorderPoint` may be set by hand; leave it null and it is derived from demand:
 *
 *   demand over lead time = avg_daily_sales * lead_time_days
 *   safety stock          = avg_daily_sales * safety_stock_days
 *   reorder point         = demand over lead time + safety stock
 *
 * A variant is short when `projected` (on_hand - reserved + in_transit) falls
 * below that point.
 */
export const reorderSettings = mysqlTable(
  'reorder_settings',
  {
    id: int('id').autoincrement().primaryKey(),
    variantId: int('variant_id')
      .notNull()
      .references(() => productVariants.id, { onDelete: 'restrict' }),
    warehouseId: int('warehouse_id')
      .notNull()
      .references(() => warehouses.id, { onDelete: 'restrict' }),
    /** Null means "derive it from demand". */
    reorderPoint: int('reorder_point'),
    /** Days of cover held against demand variability. */
    safetyStockDays: smallint('safety_stock_days').notNull().default(7),
    /** Overrides the supplier's lead time for this variant. */
    leadTimeDaysOverride: smallint('lead_time_days_override'),
    /** Days of sales history the average is taken over. */
    demandWindowDays: smallint('demand_window_days').notNull().default(30),
    /** Never suggest ordering fewer than this. */
    minOrderQty: int('min_order_qty').notNull().default(1),
    isActive: boolean('is_active').notNull().default(true),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('reorder_settings_pair_uq').on(t.variantId, t.warehouseId),
    index('reorder_settings_warehouse_idx').on(t.warehouseId),
  ],
);

export const NOTIFICATION_TYPES = [
  'low_stock',
  'ledger_drift',
  'settlement_variance',
  'unmatched_settlement',
  'system',
] as const;

/**
 * In-app notifications. `userId` null means it is for everyone — a low-stock
 * alert is not addressed to one person.
 *
 * `dedupeKey` stops one variant generating a fresh alert on every job cycle: an
 * unread notification with the same key is left alone rather than duplicated.
 */
export const notifications = mysqlTable(
  'notifications',
  {
    id: int('id').autoincrement().primaryKey(),
    userId: int('user_id').references(() => users.id, { onDelete: 'restrict' }),
    type: mysqlEnum('type', NOTIFICATION_TYPES).notNull(),
    severity: mysqlEnum('severity', ['info', 'warning', 'critical']).notNull().default('info'),
    title: varchar('title', { length: 200 }).notNull(),
    body: varchar('body', { length: 1000 }),
    entityType: varchar('entity_type', { length: 40 }),
    entityId: varchar('entity_id', { length: 64 }),
    /** One live alert per subject. */
    dedupeKey: varchar('dedupe_key', { length: 200 }),
    readAt: timestamp('read_at', { mode: 'string', fsp: 3 }),
    /** Set once the alert has also gone out by email. */
    emailedAt: timestamp('emailed_at', { mode: 'string', fsp: 3 }),
    createdAt: createdAt(),
  },
  (t) => [
    index('notifications_user_idx').on(t.userId, t.readAt),
    index('notifications_type_idx').on(t.type),
    index('notifications_dedupe_idx').on(t.dedupeKey, t.readAt),
  ],
);

export const reorderSettingsRelations = relations(reorderSettings, ({ one }) => ({
  variant: one(productVariants, {
    fields: [reorderSettings.variantId],
    references: [productVariants.id],
  }),
  warehouse: one(warehouses, {
    fields: [reorderSettings.warehouseId],
    references: [warehouses.id],
  }),
}));

export const notificationsRelations = relations(notifications, ({ one }) => ({
  user: one(users, { fields: [notifications.userId], references: [users.id] }),
}));

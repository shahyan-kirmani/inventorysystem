import { z } from 'zod';
import { moneyString, paginationQuery } from './common';
import { isoDate } from './costing';

/* -------------------------------------------------------------- dashboard */

export const dashboardQuery = z.object({
  /** Window for the sales figures. Defaults to the last 30 days. */
  from: isoDate.optional(),
  to: isoDate.optional(),
});
export type DashboardQuery = z.infer<typeof dashboardQuery>;

export const dashboard = z.object({
  from: z.string(),
  to: z.string(),
  /** Confirmed or partially dispatched — work still to do. */
  openOrders: z.number().int(),
  unitsDispatched: z.number().int(),
  revenue: moneyString,
  /** From frozen order_fees; falls back to gross where fees are uncomputed. */
  estimatedContribution: moneyString,
  lowStockCount: z.number().int(),
  unmatchedSettlements: z.number().int(),
  /** Orders whose settlement variance is outside tolerance. */
  settlementVariances: z.number().int(),
  /** Ledger rows disagreeing with stock_items. Should always be zero. */
  ledgerDrift: z.number().int(),
  unreadNotifications: z.number().int(),
});
export type Dashboard = z.infer<typeof dashboard>;

/* ----------------------------------------------------------- notifications */

export const NOTIFICATION_TYPES = [
  'low_stock',
  'ledger_drift',
  'settlement_variance',
  'unmatched_settlement',
  'system',
] as const;

export const notificationType = z.enum(NOTIFICATION_TYPES);
export type NotificationType = z.infer<typeof notificationType>;

export const notification = z.object({
  id: z.number().int(),
  userId: z.number().int().nullable(),
  type: notificationType,
  severity: z.enum(['info', 'warning', 'critical']),
  title: z.string(),
  body: z.string().nullable(),
  entityType: z.string().nullable(),
  entityId: z.string().nullable(),
  dedupeKey: z.string().nullable(),
  readAt: z.string().nullable(),
  createdAt: z.string(),
});
export type Notification = z.infer<typeof notification>;

export const notificationQuery = paginationQuery.extend({
  type: notificationType.optional(),
  unreadOnly: z
    .union([z.boolean(), z.enum(['true', 'false'])])
    .default(false)
    .transform((v) => v === true || v === 'true'),
});
export type NotificationQuery = z.infer<typeof notificationQuery>;

/* --------------------------------------------------------------- reorder */

export const upsertReorderSettingsBody = z.object({
  variantId: z.number().int().positive(),
  warehouseId: z.number().int().positive(),
  reorderPoint: z.number().int().min(0).nullish(),
  safetyStockDays: z.number().int().min(0).max(365).default(7),
  leadTimeDaysOverride: z.number().int().min(0).max(365).nullish(),
  demandWindowDays: z.number().int().min(1).max(365).default(30),
  minOrderQty: z.number().int().min(1).default(1),
  isActive: z.boolean().default(true),
});
export type UpsertReorderSettingsBody = z.infer<typeof upsertReorderSettingsBody>;

/**
 * A recommendation with EVERY input alongside it, so the number can be argued
 * with rather than taken on faith.
 */
export const reorderRecommendation = z.object({
  variantId: z.number().int(),
  sku: z.string(),
  productName: z.string(),
  warehouseId: z.number().int(),
  warehouseCode: z.string(),

  unitsSoldInWindow: z.number().int(),
  demandWindowDays: z.number().int(),
  leadTimeDays: z.number().int(),
  safetyStockDays: z.number().int(),
  reviewPeriodDays: z.number().int(),
  onHand: z.number().int(),
  reserved: z.number().int(),
  inTransit: z.number().int(),

  avgDailySales: z.string(),
  demandOverLeadTime: z.number().int(),
  safetyStock: z.number().int(),
  reorderPoint: z.number().int(),
  reorderPointIsOverride: z.boolean(),
  projected: z.number().int(),
  available: z.number().int(),

  belowReorderPoint: z.boolean(),
  shortfall: z.number().int(),
  suggestedOrderQty: z.number().int(),
  daysOfCover: z.string().nullable(),

  /** The supplier a draft PO would be raised against, when one is known. */
  preferredSupplierId: z.number().int().nullable(),
  preferredSupplierName: z.string().nullable(),
  supplierUnitPrice: moneyString.nullable(),
});
export type ReorderRecommendation = z.infer<typeof reorderRecommendation>;

export const reorderQuery = paginationQuery.extend({
  warehouseId: z.coerce.number().int().positive().optional(),
  /** Only variants at or below their reorder point. */
  onlyBelowPoint: z
    .union([z.boolean(), z.enum(['true', 'false'])])
    .default(true)
    .transform((v) => v === true || v === 'true'),
  reviewPeriodDays: z.coerce.number().int().min(0).max(365).default(30),
});
export type ReorderQuery = z.infer<typeof reorderQuery>;

/** One-click draft PO from a set of recommendations. */
export const draftPoFromReorderBody = z.object({
  warehouseId: z.number().int().positive(),
  supplierId: z.number().int().positive(),
  variantIds: z.array(z.number().int().positive()).min(1).max(200),
  reviewPeriodDays: z.number().int().min(0).max(365).default(30),
  expectedDate: isoDate.nullish(),
  reference: z.string().trim().max(100).nullish(),
});
export type DraftPoFromReorderBody = z.infer<typeof draftPoFromReorderBody>;

/* --------------------------------------------------------------- reports */

export const REPORT_GROUPINGS = ['date', 'product', 'variant', 'platform'] as const;
export const reportGrouping = z.enum(REPORT_GROUPINGS);
export type ReportGrouping = z.infer<typeof reportGrouping>;

export const salesReportQuery = z.object({
  groupBy: reportGrouping.default('date'),
  from: isoDate.optional(),
  to: isoDate.optional(),
  platformId: z.coerce.number().int().positive().optional(),
  productId: z.coerce.number().int().positive().optional(),
  /** Return text/csv instead of JSON. */
  format: z.enum(['json', 'csv']).default('json'),
});
export type SalesReportQuery = z.infer<typeof salesReportQuery>;

export const salesReportRow = z.object({
  key: z.string(),
  label: z.string(),
  orderCount: z.number().int(),
  unitsDispatched: z.number().int(),
  revenue: moneyString,
  cogs: moneyString,
  fees: moneyString,
  /** revenue - fees - cogs. */
  contribution: moneyString,
  contributionPercent: z.string(),
});
export type SalesReportRow = z.infer<typeof salesReportRow>;

export const salesReport = z.object({
  groupBy: reportGrouping,
  from: z.string().nullable(),
  to: z.string().nullable(),
  rows: z.array(salesReportRow),
  totals: salesReportRow,
});
export type SalesReport = z.infer<typeof salesReport>;

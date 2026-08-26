import { z } from 'zod';
import { moneyString, paginationQuery } from './common';
import { isoDate } from './costing';

export const SETTLEMENT_STATUSES = ['importing', 'imported', 'failed'] as const;
export const MATCH_STATUSES = ['unmatched', 'auto', 'manual', 'ignored'] as const;

export const settlementStatus = z.enum(SETTLEMENT_STATUSES);
export type SettlementStatus = z.infer<typeof settlementStatus>;

export const matchStatus = z.enum(MATCH_STATUSES);
export type MatchStatus = z.infer<typeof matchStatus>;

export const MATCH_STATUS_LABELS: Record<MatchStatus, string> = {
  unmatched: 'Unmatched',
  auto: 'Matched automatically',
  manual: 'Matched by hand',
  ignored: 'Ignored',
};

/* ------------------------------------------------------------------ import */

export const importSettlementBody = z.object({
  platformId: z.number().int().positive(),
  /** Your reference for the statement, unique per platform. */
  reference: z.string().trim().min(1).max(64),
  /** Mapper code, e.g. TIKTOK. Omit to detect it from the headers. */
  mapper: z.string().trim().min(1).max(40).optional(),
  fileName: z.string().trim().max(255).nullish(),
  periodStart: isoDate.nullish(),
  periodEnd: isoDate.nullish(),
  /** What the statement itself says was paid, for a top-level check. */
  statedTotal: moneyString.nullish(),
  currency: z.string().trim().length(3).toUpperCase().optional(),
  notes: z.string().trim().max(2000).nullish(),
  /** The raw CSV text. */
  csv: z.string().min(1).max(20_000_000),
  /** Parse and report without writing anything. */
  dryRun: z.boolean().default(false),
});
export type ImportSettlementBody = z.infer<typeof importSettlementBody>;

export const settlementLine = z.object({
  id: z.number().int(),
  settlementId: z.number().int(),
  externalOrderId: z.string().nullable(),
  lineType: z.string().nullable(),
  description: z.string().nullable(),
  grossAmount: moneyString,
  feeAmount: moneyString,
  netAmount: moneyString,
  currency: z.string(),
  postedAt: z.string().nullable(),
  matchStatus: matchStatus,
  orderId: z.number().int().nullable(),
  orderNumber: z.string().nullable(),
  matchNote: z.string().nullable(),
  rowNumber: z.number().int().nullable(),
});
export type SettlementLine = z.infer<typeof settlementLine>;

export const settlement = z.object({
  id: z.number().int(),
  reference: z.string(),
  platformId: z.number().int(),
  platformCode: z.string(),
  status: settlementStatus,
  periodStart: z.string().nullable(),
  periodEnd: z.string().nullable(),
  statedTotal: moneyString.nullable(),
  importedTotal: moneyString,
  /** statedTotal - importedTotal, when the statement declared a total. */
  totalVariance: moneyString.nullable(),
  currency: z.string(),
  fileName: z.string().nullable(),
  rowCount: z.number().int(),
  matchedCount: z.number().int(),
  unmatchedCount: z.number().int(),
  notes: z.string().nullable(),
  createdAt: z.string(),
});
export type Settlement = z.infer<typeof settlement>;

export const importResult = z.object({
  dryRun: z.boolean(),
  mapper: z.string(),
  settlement: settlement.nullable(),
  rowsParsed: z.number().int(),
  rowsImported: z.number().int(),
  autoMatched: z.number().int(),
  unmatched: z.number().int(),
  /** Rows the mapper could not use, with the reason. */
  skipped: z.array(z.object({ rowNumber: z.number().int(), reason: z.string() })),
  /** Orders whose variance exceeded the tolerance after this import. */
  flaggedVariances: z.array(
    z.object({
      orderId: z.number().int(),
      orderNumber: z.string(),
      estimatedSettlement: moneyString,
      actualSettlement: moneyString,
      variance: moneyString,
    }),
  ),
});
export type ImportResult = z.infer<typeof importResult>;

/* ---------------------------------------------------------------- matching */

export const matchLineBody = z.object({
  orderId: z.number().int().positive(),
  note: z.string().trim().max(500).nullish(),
});
export type MatchLineBody = z.infer<typeof matchLineBody>;

export const unmatchLineBody = z.object({
  note: z.string().trim().max(500).nullish(),
});
export type UnmatchLineBody = z.infer<typeof unmatchLineBody>;

export const ignoreLineBody = z.object({
  note: z.string().trim().min(3).max(500),
});
export type IgnoreLineBody = z.infer<typeof ignoreLineBody>;

export const settlementLineQuery = paginationQuery.extend({
  settlementId: z.coerce.number().int().positive().optional(),
  platformId: z.coerce.number().int().positive().optional(),
  matchStatus: matchStatus.optional(),
  orderId: z.coerce.number().int().positive().optional(),
  search: z.string().trim().min(1).max(120).optional(),
});
export type SettlementLineQuery = z.infer<typeof settlementLineQuery>;

export const settlementQuery = paginationQuery.extend({
  platformId: z.coerce.number().int().positive().optional(),
});
export type SettlementQuery = z.infer<typeof settlementQuery>;

/* ----------------------------------------------------------- reconciliation */

export const orderReconciliation = z.object({
  orderId: z.number().int(),
  orderNumber: z.string(),
  platformCode: z.string(),
  currency: z.string(),
  /** What the fee engine predicted. */
  estimatedSettlement: moneyString,
  /** Sum of every settlement line attached to the order. */
  actualSettlement: moneyString,
  variance: moneyString,
  withinTolerance: z.boolean(),
  lineCount: z.number().int(),
  totalCogs: moneyString,
  /** actual - cogs. The real profit on this order. */
  contribution: moneyString,
  lastReconciledAt: z.string(),
});
export type OrderReconciliation = z.infer<typeof orderReconciliation>;

export const reconciliationQuery = paginationQuery.extend({
  platformId: z.coerce.number().int().positive().optional(),
  /** Only orders whose variance is outside tolerance. */
  onlyVariances: z
    .union([z.boolean(), z.enum(['true', 'false'])])
    .default(false)
    .transform((v) => v === true || v === 'true'),
  from: isoDate.optional(),
  to: isoDate.optional(),
});
export type ReconciliationQuery = z.infer<typeof reconciliationQuery>;

/**
 * Contribution across a period, reconciled against what was actually paid.
 *
 *   contribution = sum(actual_settlement) - sum(cogs) - sum(direct_expenses)
 */
export const contributionReport = z.object({
  from: z.string().nullable(),
  to: z.string().nullable(),
  orderCount: z.number().int(),
  totalEstimated: moneyString,
  totalActual: moneyString,
  totalVariance: moneyString,
  totalCogs: moneyString,
  totalContribution: moneyString,
  /** Orders reconciled outside tolerance, needing attention. */
  varianceCount: z.number().int(),
  byPlatform: z.array(
    z.object({
      platformId: z.number().int(),
      platformCode: z.string(),
      orderCount: z.number().int(),
      totalActual: moneyString,
      totalCogs: moneyString,
      totalContribution: moneyString,
    }),
  ),
});
export type ContributionReport = z.infer<typeof contributionReport>;

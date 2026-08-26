import { z } from 'zod';
import { exportFormat, moneyString, paginationQuery } from './common';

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

export const movementType = z.enum(MOVEMENT_TYPES);
export type MovementType = z.infer<typeof movementType>;

/** A reason is mandatory on anything a human initiates by hand. */
export const reason = z.string().trim().min(3, 'a reason is required').max(500);

/* ------------------------------------------------------------ stock levels */

export const stockItem = z.object({
  id: z.number().int(),
  variantId: z.number().int(),
  warehouseId: z.number().int(),
  onHand: z.number().int(),
  reserved: z.number().int(),
  inTransit: z.number().int(),
  /** Derived: on_hand - reserved. */
  available: z.number().int(),
  /** Derived: on_hand - reserved + in_transit. */
  projected: z.number().int(),
  avgUnitCost: moneyString,
  /** Derived: on_hand * avg_unit_cost. */
  stockValue: moneyString,
  updatedAt: z.string(),
});
export type StockItem = z.infer<typeof stockItem>;

export const stockLevelRow = stockItem.extend({
  sku: z.string(),
  variantName: z.string().nullable(),
  productId: z.number().int(),
  productName: z.string(),
  warehouseCode: z.string(),
  warehouseName: z.string(),
  isArchived: z.boolean(),
});
export type StockLevelRow = z.infer<typeof stockLevelRow>;

export const stockLevelQuery = paginationQuery.extend({
  variantId: z.coerce.number().int().positive().optional(),
  productId: z.coerce.number().int().positive().optional(),
  warehouseId: z.coerce.number().int().positive().optional(),
  search: z.string().trim().min(1).max(120).optional(),
  /** Hide rows that have never held stock and hold none now. */
  onlyInStock: z
    .union([z.boolean(), z.enum(['true', 'false'])])
    .default(false)
    .transform((v) => v === true || v === 'true'),
  includeArchived: z
    .union([z.boolean(), z.enum(['true', 'false'])])
    .default(false)
    .transform((v) => v === true || v === 'true'),
  /** `csv` downloads the filtered rows, ignoring pagination. */
  format: exportFormat,
});
export type StockLevelQuery = z.infer<typeof stockLevelQuery>;

/* ----------------------------------------------------------------- ledger */

export const ledgerEntry = z.object({
  id: z.number().int(),
  variantId: z.number().int(),
  warehouseId: z.number().int(),
  movementType: movementType,
  qtyDelta: z.number().int(),
  reservedDelta: z.number().int(),
  inTransitDelta: z.number().int(),
  onHandAfter: z.number().int(),
  reservedAfter: z.number().int(),
  inTransitAfter: z.number().int(),
  unitCost: moneyString.nullable(),
  avgUnitCostAfter: moneyString,
  refType: z.string().nullable(),
  refId: z.string().nullable(),
  reason: z.string().nullable(),
  correlationId: z.string(),
  userId: z.number().int().nullable(),
  createdAt: z.string(),
});
export type LedgerEntry = z.infer<typeof ledgerEntry>;

export const ledgerRow = ledgerEntry.extend({
  sku: z.string(),
  productName: z.string(),
  warehouseCode: z.string(),
  userName: z.string().nullable(),
});
export type LedgerRow = z.infer<typeof ledgerRow>;

export const ledgerQuery = paginationQuery.extend({
  variantId: z.coerce.number().int().positive().optional(),
  productId: z.coerce.number().int().positive().optional(),
  warehouseId: z.coerce.number().int().positive().optional(),
  movementType: movementType.optional(),
  refType: z.string().trim().max(40).optional(),
  refId: z.string().trim().max(64).optional(),
  correlationId: z.string().trim().max(36).optional(),
  userId: z.coerce.number().int().positive().optional(),
  from: z.string().datetime({ offset: true }).optional(),
  to: z.string().datetime({ offset: true }).optional(),
  /** `csv` downloads the filtered rows, ignoring pagination. */
  format: exportFormat,
});
export type LedgerQuery = z.infer<typeof ledgerQuery>;

/* ------------------------------------------------------------ adjustments */

export const adjustmentLine = z.object({
  variantId: z.number().int().positive(),
  /** Signed: negative writes stock off, positive writes it on. */
  qtyDelta: z.number().int().refine((v) => v !== 0, 'qtyDelta cannot be zero'),
});

export const createAdjustmentBody = z.object({
  warehouseId: z.number().int().positive(),
  lines: z.array(adjustmentLine).min(1).max(500),
  /** Mandatory — an adjustment with no explanation is not auditable. */
  reason,
  refType: z.string().trim().max(40).optional(),
  refId: z.string().trim().max(64).optional(),
});
export type CreateAdjustmentBody = z.infer<typeof createAdjustmentBody>;

/* -------------------------------------------------------------- receiving */

export const receiptLine = z.object({
  variantId: z.number().int().positive(),
  qty: z.number().int().positive(),
  /** Landed cost per unit; feeds the moving average. */
  unitCost: moneyString,
});

export const createReceiptBody = z.object({
  warehouseId: z.number().int().positive(),
  lines: z.array(receiptLine).min(1).max(500),
  reason: reason.optional(),
  refType: z.string().trim().max(40).optional(),
  refId: z.string().trim().max(64).optional(),
});
export type CreateReceiptBody = z.infer<typeof createReceiptBody>;

/* -------------------------------------------------------------- transfers */

export const transferLine = z.object({
  variantId: z.number().int().positive(),
  qty: z.number().int().positive(),
});

export const createTransferBody = z
  .object({
    fromWarehouseId: z.number().int().positive(),
    toWarehouseId: z.number().int().positive(),
    lines: z.array(transferLine).min(1).max(500),
    reason,
  })
  .refine(
    (v) => v.fromWarehouseId !== v.toWarehouseId,
    'source and destination warehouses must differ',
  );
export type CreateTransferBody = z.infer<typeof createTransferBody>;

/* ----------------------------------------------------------- reservations */

export const createReservationBody = z.object({
  variantId: z.number().int().positive(),
  warehouseId: z.number().int().positive(),
  qty: z.number().int().positive(),
  refType: z.string().trim().min(1).max(40),
  refId: z.string().trim().min(1).max(64),
});
export type CreateReservationBody = z.infer<typeof createReservationBody>;

export const releaseReservationBody = z.object({
  qty: z.number().int().positive().optional(),
  reason: reason.optional(),
});
export type ReleaseReservationBody = z.infer<typeof releaseReservationBody>;

export const stockReservation = z.object({
  id: z.number().int(),
  variantId: z.number().int(),
  warehouseId: z.number().int(),
  qty: z.number().int(),
  qtyReleased: z.number().int(),
  qtyConsumed: z.number().int(),
  status: z.enum(['active', 'partially_released', 'released', 'consumed']),
  refType: z.string(),
  refId: z.string(),
  createdAt: z.string(),
  closedAt: z.string().nullable(),
});
export type StockReservation = z.infer<typeof stockReservation>;

/* --------------------------------------------------------------- movement */

/** The shape callers hand to applyMovements(). Mirrors the service input. */
export const movementResult = z.object({
  correlationId: z.string(),
  entries: z.array(ledgerEntry),
  items: z.array(stockItem),
});
export type MovementResult = z.infer<typeof movementResult>;

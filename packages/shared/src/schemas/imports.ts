import { z } from 'zod';
import { moneyString } from './common';
import { reason } from './inventory';

/**
 * Bulk CSV import.
 *
 * Both importers are all-or-nothing: every row is validated before anything is
 * written, and a single bad row aborts the whole file. Half-imported catalogues
 * and half-imported opening balances are far more expensive to unpick than a
 * rejected upload, and stock in particular must never be partially applied.
 *
 * `dryRun` runs the identical validation and reports exactly what would happen
 * without writing. The UI always dry-runs first.
 */

export const importRowIssue = z.object({
  /** 1-based line number in the file, counting the header as line 1. */
  rowNumber: z.number().int(),
  column: z.string().nullable(),
  message: z.string(),
});
export type ImportRowIssue = z.infer<typeof importRowIssue>;

const csvText = z.string().min(1).max(20_000_000);

/* ------------------------------------------------------------- catalogue */

/**
 * `skip` leaves an existing SKU untouched and reports it; `update` overwrites
 * the descriptive fields on it. Neither ever archives or deletes anything.
 */
export const importExistingMode = z.enum(['skip', 'update']);
export type ImportExistingMode = z.infer<typeof importExistingMode>;

export const importProductsBody = z.object({
  csv: csvText,
  dryRun: z.boolean().default(false),
  /** What to do when a row's SKU already exists. */
  onExisting: importExistingMode.default('skip'),
  /**
   * Create categories named in the file that do not exist yet. Off by default
   * so a typo produces an error rather than a junk category.
   */
  createMissingCategories: z.boolean().default(false),
});
export type ImportProductsBody = z.infer<typeof importProductsBody>;

export const productImportResult = z.object({
  dryRun: z.boolean(),
  /** False when errors were found; nothing was written in that case. */
  committed: z.boolean(),
  rowsParsed: z.number().int(),
  productsCreated: z.number().int(),
  variantsCreated: z.number().int(),
  variantsUpdated: z.number().int(),
  categoriesCreated: z.number().int(),
  /** Rows deliberately not applied, e.g. an existing SKU under `skip`. */
  skipped: z.array(importRowIssue),
  /** Rows that could not be applied. Any entry here aborts the import. */
  errors: z.array(importRowIssue),
});
export type ProductImportResult = z.infer<typeof productImportResult>;

/* ------------------------------------------------------------------ stock */

/**
 * How the `qty` column is interpreted:
 *
 *   receive  a positive receipt at `unit_cost`, moving the weighted average
 *   adjust   a signed delta, written as a manual adjustment
 *   set      an absolute target on-hand; the delta is computed under lock
 *
 * All three go through applyMovements(), so all three write ledger rows.
 */
export const stockImportMode = z.enum(['receive', 'adjust', 'set']);
export type StockImportMode = z.infer<typeof stockImportMode>;

export const importStockBody = z.object({
  csv: csvText,
  dryRun: z.boolean().default(false),
  mode: stockImportMode,
  /** Used for rows whose `warehouse` column is blank. */
  defaultWarehouseId: z.number().int().positive().optional(),
  /** Mandatory: an unexplained bulk stock change is not auditable. */
  reason,
});
export type ImportStockBody = z.infer<typeof importStockBody>;

export const stockImportPreviewRow = z.object({
  rowNumber: z.number().int(),
  sku: z.string(),
  variantId: z.number().int(),
  warehouseId: z.number().int(),
  warehouseCode: z.string(),
  /** on_hand before this import, read under lock. */
  onHandBefore: z.number().int(),
  /** The change that will be applied to on_hand. */
  qtyDelta: z.number().int(),
  onHandAfter: z.number().int(),
  unitCost: moneyString.nullable(),
});
export type StockImportPreviewRow = z.infer<typeof stockImportPreviewRow>;

export const stockImportResult = z.object({
  dryRun: z.boolean(),
  committed: z.boolean(),
  mode: stockImportMode,
  rowsParsed: z.number().int(),
  movementsApplied: z.number().int(),
  /** Null on a dry run or a failed import. */
  correlationId: z.string().nullable(),
  /** Rows with no net effect, e.g. `set` to the quantity already on hand. */
  skipped: z.array(importRowIssue),
  errors: z.array(importRowIssue),
  /** What each applied row did, in file order. */
  rows: z.array(stockImportPreviewRow),
});
export type StockImportResult = z.infer<typeof stockImportResult>;

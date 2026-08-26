import type {
  ImportRowIssue,
  ImportStockBody,
  StockImportPreviewRow,
  StockImportResult,
} from '@inventory/shared';
import { db, type Tx } from '../../db/client';
import { withAudit, type AuditContext } from '../../lib/audit';
import { normaliseHeader, normaliseRow, parseCsv } from '../../lib/csv';
import { Decimal, toMoneyString } from '../../lib/money';
import { ValidationError } from '../../lib/errors';
import * as catalogRepo from '../catalog/repo';
import {
  applyMovements,
  lockStockItems,
  stockKey,
  type StockMovement,
} from './stock-movement.service';

/**
 * Bulk stock import.
 *
 * HARD RULE 2: every row here becomes a movement through applyMovements(). This
 * file never touches stock_items or stock_ledger itself.
 *
 * The whole file is one applyMovements() call inside one transaction, so it
 * shares a single correlation id and a single lock ordering. Either the entire
 * file lands or none of it does — a partially applied stock file leaves numbers
 * nobody can reconcile.
 */

export const STOCK_IMPORT_COLUMNS = ['sku', 'warehouse', 'qty', 'unit_cost'] as const;

export const STOCK_IMPORT_TEMPLATE = `${STOCK_IMPORT_COLUMNS.join(',')}\r
SOCKS-COLOUR-RED,MAIN,24,4.5000\r
SOCKS-COLOUR-BLUE,MAIN,12,4.5000\r
`;

class Rollback extends Error {
  constructor(readonly result: StockImportResult) {
    super('import rolled back');
  }
}

interface ParsedRow {
  rowNumber: number;
  sku: string;
  warehouseCode?: string;
  qty: number;
  unitCost?: string;
}

function optional(row: Record<string, string>, column: string): string | undefined {
  const value = row[column];
  return value === undefined || value === '' ? undefined : value;
}

function readRow(
  raw: Record<string, string>,
  rowNumber: number,
  mode: ImportStockBody['mode'],
  errors: ImportRowIssue[],
): ParsedRow | null {
  const row = normaliseRow(raw);
  const before = errors.length;

  const sku = optional(row, 'sku');
  if (!sku) errors.push({ rowNumber, column: 'sku', message: 'is required' });

  const qtyText = optional(row, 'qty');
  let qty = 0;
  if (qtyText === undefined) {
    errors.push({ rowNumber, column: 'qty', message: 'is required' });
  } else {
    const parsed = Number(qtyText);
    if (!Number.isInteger(parsed)) {
      errors.push({ rowNumber, column: 'qty', message: `"${qtyText}" is not a whole number` });
    } else if (mode === 'receive' && parsed <= 0) {
      errors.push({ rowNumber, column: 'qty', message: 'must be positive when receiving' });
    } else if (mode === 'set' && parsed < 0) {
      errors.push({ rowNumber, column: 'qty', message: 'cannot set on-hand below zero' });
    } else if (mode === 'adjust' && parsed === 0) {
      errors.push({ rowNumber, column: 'qty', message: 'an adjustment of zero does nothing' });
    } else {
      qty = parsed;
    }
  }

  const costText = optional(row, 'unit_cost');
  let unitCost: string | undefined;
  if (costText !== undefined) {
    // Money is decimal.js end to end — never a JS number (hard rule 1).
    let amount: Decimal;
    try {
      amount = new Decimal(costText.replace(/[^0-9.\-]/g, ''));
    } catch {
      errors.push({ rowNumber, column: 'unit_cost', message: `"${costText}" is not a number` });
      return null;
    }
    if (amount.isNegative()) {
      errors.push({ rowNumber, column: 'unit_cost', message: 'cannot be negative' });
    } else {
      unitCost = toMoneyString(amount);
    }
  } else if (mode === 'receive') {
    errors.push({ rowNumber, column: 'unit_cost', message: 'is required when receiving' });
  }

  if (errors.length !== before) return null;

  return { rowNumber, sku: sku!.toUpperCase(), warehouseCode: optional(row, 'warehouse'), qty, unitCost };
}

/** Resolves SKUs and warehouse codes to ids, recording a row error for each miss. */
async function resolveTargets(
  tx: Tx,
  rows: readonly ParsedRow[],
  defaultWarehouseId: number | undefined,
  errors: ImportRowIssue[],
) {
  const variantCache = new Map<string, { id: number; archived: boolean }>();
  const warehouseCache = new Map<string, { id: number; code: string; archived: boolean }>();
  const resolved: (ParsedRow & { variantId: number; warehouseId: number; warehouseCode: string })[] = [];

  let defaultWarehouse: { id: number; code: string } | null = null;
  if (defaultWarehouseId !== undefined) {
    const row = await catalogRepo.findWarehouseById(defaultWarehouseId, tx);
    if (!row) throw new ValidationError('defaultWarehouseId does not exist', { defaultWarehouseId });
    if (row.isArchived) throw new ValidationError('defaultWarehouseId is archived', { defaultWarehouseId });
    defaultWarehouse = { id: row.id, code: row.code };
  }

  for (const row of rows) {
    let variant = variantCache.get(row.sku);
    if (!variant) {
      const found = await catalogRepo.findVariantBySku(row.sku, tx);
      if (!found) {
        errors.push({ rowNumber: row.rowNumber, column: 'sku', message: `no variant with SKU ${row.sku}` });
        continue;
      }
      variant = { id: found.id, archived: found.isArchived };
      variantCache.set(row.sku, variant);
    }
    if (variant.archived) {
      errors.push({
        rowNumber: row.rowNumber,
        column: 'sku',
        message: `SKU ${row.sku} is archived — unarchive it before moving stock`,
      });
      continue;
    }

    let warehouse: { id: number; code: string } | null = null;
    if (row.warehouseCode) {
      const code = row.warehouseCode.toUpperCase();
      let cached = warehouseCache.get(code);
      if (!cached) {
        const found = await catalogRepo.findWarehouseByCode(code, tx);
        if (!found) {
          errors.push({
            rowNumber: row.rowNumber,
            column: 'warehouse',
            message: `no warehouse with code ${code}`,
          });
          continue;
        }
        cached = { id: found.id, code: found.code, archived: found.isArchived };
        warehouseCache.set(code, cached);
      }
      if (cached.archived) {
        errors.push({
          rowNumber: row.rowNumber,
          column: 'warehouse',
          message: `warehouse ${code} is archived`,
        });
        continue;
      }
      warehouse = { id: cached.id, code: cached.code };
    } else if (defaultWarehouse) {
      warehouse = defaultWarehouse;
    } else {
      errors.push({
        rowNumber: row.rowNumber,
        column: 'warehouse',
        message: 'is blank and no default warehouse was supplied',
      });
      continue;
    }

    resolved.push({ ...row, variantId: variant.id, warehouseId: warehouse.id, warehouseCode: warehouse.code });
  }

  return resolved;
}

export async function importStock(
  input: ImportStockBody,
  ctx: AuditContext,
): Promise<StockImportResult> {
  const parsed = parseCsv(input.csv);

  const headers = new Set(parsed.headers.map(normaliseHeader));
  for (const required of ['sku', 'qty'] as const) {
    if (!headers.has(required)) {
      throw new ValidationError(`This file has no ${required} column`, {
        headers: parsed.headers,
        expected: STOCK_IMPORT_COLUMNS,
      });
    }
  }
  if (parsed.rows.length === 0) throw new ValidationError('This file has a header but no rows');

  const errors: ImportRowIssue[] = [];
  const skipped: ImportRowIssue[] = [];

  const rows = parsed.rows
    .map((raw, index) => readRow(raw, index + 2, input.mode, errors))
    .filter((row): row is ParsedRow => row !== null);

  const result: StockImportResult = {
    dryRun: input.dryRun,
    committed: false,
    mode: input.mode,
    rowsParsed: parsed.rows.length,
    movementsApplied: 0,
    correlationId: null,
    skipped,
    errors,
    rows: [],
  };

  // Field errors do not short-circuit: resolution and the duplicate check below
  // still run over the rows that parsed, so one upload reports every problem in
  // the file rather than the first kind of problem.

  try {
    await db.transaction(async (tx) =>
      withAudit(
        tx,
        {
          entityType: 'stock_import',
          action: 'execute',
          entityIdFrom: (r: StockImportResult) => r.correlationId,
          afterFrom: (r: StockImportResult) => ({
            correlationId: r.correlationId,
            mode: input.mode,
            reason: input.reason,
            rowsParsed: r.rowsParsed,
            movementsApplied: r.movementsApplied,
          }),
          context: ctx,
        },
        async (t) => {
          const targets = await resolveTargets(t, rows, input.defaultWarehouseId, errors);

          // The duplicate check reads nothing, so it runs even when resolution
          // already found problems — one upload, every problem.
          //
          // One row per (variant, warehouse): two rows for the same pair in one
          // file is almost always a mistake, and silently summing them would
          // hide it.
          const seen = new Map<string, number>();
          for (const target of targets) {
            const key = stockKey(target.variantId, target.warehouseId);
            const first = seen.get(key);
            if (first !== undefined) {
              errors.push({
                rowNumber: target.rowNumber,
                column: 'sku',
                message: `${target.sku} in ${target.warehouseCode} also appears on line ${first}`,
              });
            } else {
              seen.set(key, target.rowNumber);
            }
          }
          if (errors.length > 0) throw new Rollback(result);

          // Lock first, in the same canonical order applyMovements() uses, so
          // `set` computes its delta against an on-hand nobody can move under it.
          const states = await lockStockItems(t, targets);

          const movements: StockMovement[] = [];
          const preview: StockImportPreviewRow[] = [];

          for (const target of targets) {
            const state = states.get(stockKey(target.variantId, target.warehouseId))!;

            const qtyDelta =
              input.mode === 'set' ? target.qty - state.onHand : target.qty;

            if (qtyDelta === 0) {
              skipped.push({
                rowNumber: target.rowNumber,
                column: 'qty',
                message: `${target.sku} is already at ${target.qty} in ${target.warehouseCode}`,
              });
              continue;
            }

            // A `set` that writes stock on has no cost of its own, so it is an
            // adjustment: it must not move the weighted average (hard rule:
            // average cost changes on receipts only).
            const type = input.mode === 'receive' ? 'receipt' : 'adjustment';

            movements.push({
              variantId: target.variantId,
              warehouseId: target.warehouseId,
              type,
              qtyDelta,
              unitCost: type === 'receipt' ? target.unitCost : undefined,
              refType: `stock_import_${input.mode}`,
              refId: null,
              reason: input.reason,
            });

            preview.push({
              rowNumber: target.rowNumber,
              sku: target.sku,
              variantId: target.variantId,
              warehouseId: target.warehouseId,
              warehouseCode: target.warehouseCode,
              onHandBefore: state.onHand,
              qtyDelta,
              onHandAfter: state.onHand + qtyDelta,
              unitCost: type === 'receipt' ? (target.unitCost ?? null) : null,
            });
          }

          result.rows = preview;

          if (movements.length === 0) {
            // Every row was a no-op. Nothing to apply, and nothing wrong either.
            result.committed = !input.dryRun;
            if (input.dryRun) throw new Rollback(result);
            return result;
          }

          // applyMovements() enforces the invariants: it rejects the batch if a
          // row would drive on_hand negative or leave reserved > on_hand.
          const applied = await applyMovements(t, movements, { userId: ctx.userId });

          result.correlationId = applied.correlationId;
          result.movementsApplied = movements.length;

          if (input.dryRun) throw new Rollback(result);

          result.committed = true;
          return result;
        },
      ),
    );
  } catch (err) {
    if (err instanceof Rollback) {
      // A dry run reports the correlation id it would not keep.
      if (err.result.dryRun) err.result.correlationId = null;
      return byLine(err.result);
    }
    throw err;
  }

  return byLine(result);
}

/**
 * Errors are collected in two passes — field validation, then resolution — so
 * they are sorted back into file order before the operator sees them.
 */
function byLine(result: StockImportResult): StockImportResult {
  result.errors.sort((a, b) => a.rowNumber - b.rowNumber);
  result.skipped.sort((a, b) => a.rowNumber - b.rowNumber);
  return result;
}

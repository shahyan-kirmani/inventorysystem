import { randomUUID } from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import type { MovementType } from '@inventory/shared';
import type { Tx } from '../../db/client';
import { stockItems, stockLedger } from '../../db/schema/index';
import { InsufficientStockError, ValidationError } from '../../lib/errors';
import { toMoneyString, weightedAverageCost } from '../../lib/money';

/**
 * HARD RULE 2 (CLAUDE.md): every stock change in this system goes through
 * applyMovements(). Nothing else writes to stock_items or stock_ledger — not
 * receiving, not orders, not returns, not adjustments. No exceptions.
 *
 * HARD RULE 3: stock_ledger is append-only. This file only ever INSERTs into it.
 *
 * HARD RULE 4: every call runs inside the caller's transaction and takes
 * SELECT ... FOR UPDATE on each affected stock_items row, locked in ascending
 * (variant_id, warehouse_id) order so concurrent callers can never deadlock.
 */

export interface StockMovement {
  variantId: number;
  warehouseId: number;
  type: MovementType;
  /** Change to on_hand. */
  qtyDelta?: number;
  /** Change to reserved. */
  reservedDelta?: number;
  /** Change to in_transit. */
  inTransitDelta?: number;
  /** Required for receipts; ignored otherwise. Feeds the moving average. */
  unitCost?: string;
  refType?: string | null;
  refId?: string | null;
  reason?: string | null;
}

export interface MovementContext {
  userId?: number | null;
  /** Supply one to tie several applyMovements() calls together; otherwise generated. */
  correlationId?: string;
}

export interface AppliedMovements {
  correlationId: string;
  entries: (typeof stockLedger.$inferSelect)[];
  items: (typeof stockItems.$inferSelect)[];
}

export interface StockState {
  id: number;
  variantId: number;
  warehouseId: number;
  onHand: number;
  reserved: number;
  inTransit: number;
  avgUnitCost: string;
}

interface PlannedEntry {
  movement: StockMovement;
  state: StockState;
  onHandAfter: number;
  reservedAfter: number;
  inTransitAfter: number;
  avgUnitCostAfter: string;
}

/**
 * Movements that bring units IN at a known cost, and therefore move the weighted
 * average. CLAUDE.md phrases the rule as "average cost changes on receipts only";
 * these three are all receipts from the receiving warehouse's point of view:
 *
 *   receipt      goods arriving from a supplier
 *   transfer_in  goods arriving from another warehouse, at the cost they left at
 *   return       goods coming back from a customer, at the COGS they shipped at
 *
 * Excluding transfer_in or return would value that stock at zero and silently
 * destroy stock value. Sales, reservations, releases and write-offs never touch
 * the average — that is what keeps COGS snapshots stable (hard rule 8).
 */
const COST_BEARING_TYPES = new Set<MovementType>(['receipt', 'transfer_in', 'return']);

const key = (variantId: number, warehouseId: number) => `${variantId}:${warehouseId}`;

/** Ascending (variantId, warehouseId) — the lock order every caller shares. */
function byLockOrder(
  a: { variantId: number; warehouseId: number },
  b: { variantId: number; warehouseId: number },
): number {
  if (a.variantId !== b.variantId) return a.variantId - b.variantId;
  return a.warehouseId - b.warehouseId;
}

/**
 * Locks the row, creating it first if this variant has never been stocked in
 * this warehouse. The INSERT ... ON DUPLICATE KEY UPDATE is a no-op update that
 * exists purely to make row creation safe under concurrency: two transactions
 * racing to stock the same variant cannot both insert, and the loser blocks
 * until the winner commits rather than failing on the unique index.
 */
async function lockStockItem(
  tx: Tx,
  variantId: number,
  warehouseId: number,
): Promise<StockState> {
  const selectForUpdate = async () => {
    const rows = await tx
      .select()
      .from(stockItems)
      .where(and(eq(stockItems.variantId, variantId), eq(stockItems.warehouseId, warehouseId)))
      .for('update')
      .limit(1);
    return rows[0] ?? null;
  };

  let row = await selectForUpdate();

  if (!row) {
    await tx.execute(sql`
      insert into ${stockItems} (variant_id, warehouse_id)
      values (${variantId}, ${warehouseId})
      on duplicate key update variant_id = variant_id
    `);
    row = await selectForUpdate();
  }

  if (!row) {
    // Unreachable: the insert above guarantees the row exists.
    throw new Error(`Could not lock stock_items for variant ${variantId}/${warehouseId}`);
  }

  return {
    id: row.id,
    variantId: row.variantId,
    warehouseId: row.warehouseId,
    onHand: row.onHand,
    reserved: row.reserved,
    inTransit: row.inTransit,
    avgUnitCost: row.avgUnitCost,
  };
}

/**
 * The three invariants from CLAUDE.md, checked against the state the movement
 * would produce:
 *
 *   on_hand  + delta >= 0
 *   reserved + delta >= 0
 *   reserved + delta <= on_hand + delta      (reserved never exceeds on-hand)
 */
function validate(
  movement: StockMovement,
  state: StockState,
  onHandAfter: number,
  reservedAfter: number,
  inTransitAfter: number,
): void {
  const where = { variantId: state.variantId, warehouseId: state.warehouseId };

  if (onHandAfter < 0) {
    throw new InsufficientStockError(
      `Not enough stock on hand: ${state.onHand} available, tried to remove ${Math.abs(movement.qtyDelta ?? 0)}`,
      { ...where, requested: Math.abs(movement.qtyDelta ?? 0), onHand: state.onHand },
    );
  }

  if (reservedAfter < 0) {
    throw new InsufficientStockError(
      `Cannot release more than is reserved: ${state.reserved} reserved, tried to release ${Math.abs(movement.reservedDelta ?? 0)}`,
      { ...where, requested: Math.abs(movement.reservedDelta ?? 0), reserved: state.reserved },
    );
  }

  if (reservedAfter > onHandAfter) {
    const available = state.onHand - state.reserved;
    throw new InsufficientStockError(
      `Not enough available stock: ${available} available (${state.onHand} on hand, ${state.reserved} reserved), tried to reserve ${movement.reservedDelta ?? 0}`,
      {
        ...where,
        requested: movement.reservedDelta ?? 0,
        available,
        onHand: state.onHand,
        reserved: state.reserved,
      },
    );
  }

  if (inTransitAfter < 0) {
    throw new InsufficientStockError(
      `Cannot remove more than is in transit: ${state.inTransit} in transit`,
      { ...where, requested: Math.abs(movement.inTransitDelta ?? 0) },
    );
  }
}

/**
 * Locks a set of (variant, warehouse) rows in the canonical ascending order and
 * returns their current state.
 *
 * Exported for callers that must read on-hand before deciding what movement to
 * make — the bulk stock importer's `set` mode computes `target - on_hand`, and
 * reading that outside a lock would race with any concurrent dispatch. Because
 * the order here is the same order applyMovements() uses, a caller that locks
 * through this function and then calls applyMovements() in the same transaction
 * still cannot deadlock (hard rule 4).
 *
 * This reads only; it never writes stock_items or stock_ledger.
 */
export async function lockStockItems(
  tx: Tx,
  keys: readonly { variantId: number; warehouseId: number }[],
): Promise<Map<string, StockState>> {
  const ordered = [...keys].sort(byLockOrder);
  const states = new Map<string, StockState>();

  for (const target of ordered) {
    const k = key(target.variantId, target.warehouseId);
    if (!states.has(k)) {
      states.set(k, await lockStockItem(tx, target.variantId, target.warehouseId));
    }
  }

  return states;
}

/** The map key lockStockItems() returns state under. */
export function stockKey(variantId: number, warehouseId: number): string {
  return key(variantId, warehouseId);
}

/**
 * Applies a batch of movements atomically inside the caller's transaction.
 *
 * 1. Sort by (variantId, warehouseId) for a consistent lock order
 * 2. SELECT ... FOR UPDATE each stock_items row, creating it if missing
 * 3. Validate ALL movements before applying ANY
 * 4. Recalculate avg_unit_cost for receipt movements only
 * 5. Update stock_items, then insert the stock_ledger rows
 *
 * Either every movement lands or none does — a rejected batch leaves no ledger
 * rows behind at all.
 */
export async function applyMovements(
  tx: Tx,
  movements: StockMovement[],
  ctx: MovementContext = {},
): Promise<AppliedMovements> {
  if (movements.length === 0) {
    throw new ValidationError('applyMovements requires at least one movement');
  }

  const correlationId = ctx.correlationId ?? randomUUID();

  // 1. Consistent lock order. Sorting a copy leaves the caller's array alone,
  //    but ledger rows are written in this same order so a batch reads cleanly.
  const ordered = [...movements].sort(byLockOrder);

  // 2. Lock every affected row once, in ascending key order.
  const states = new Map<string, StockState>();
  for (const movement of ordered) {
    const k = key(movement.variantId, movement.warehouseId);
    if (!states.has(k)) {
      states.set(k, await lockStockItem(tx, movement.variantId, movement.warehouseId));
    }
  }

  // 3. Validate everything before writing anything. Running totals are carried
  //    forward so a batch touching one row twice is checked at each step, not
  //    just against the state it started from.
  const planned: PlannedEntry[] = [];

  for (const movement of ordered) {
    const state = states.get(key(movement.variantId, movement.warehouseId))!;

    const qtyDelta = movement.qtyDelta ?? 0;
    const reservedDelta = movement.reservedDelta ?? 0;
    const inTransitDelta = movement.inTransitDelta ?? 0;

    if (qtyDelta === 0 && reservedDelta === 0 && inTransitDelta === 0) {
      throw new ValidationError('A movement must change at least one quantity', {
        variantId: movement.variantId,
        warehouseId: movement.warehouseId,
        type: movement.type,
      });
    }

    const onHandAfter = state.onHand + qtyDelta;
    const reservedAfter = state.reserved + reservedDelta;
    const inTransitAfter = state.inTransit + inTransitDelta;

    validate(movement, state, onHandAfter, reservedAfter, inTransitAfter);

    // 4. The moving average moves on cost-bearing inbound movements only.
    let avgUnitCostAfter = state.avgUnitCost;
    if (COST_BEARING_TYPES.has(movement.type)) {
      if (movement.unitCost === undefined) {
        throw new ValidationError(`A ${movement.type} movement requires a unitCost`, {
          variantId: movement.variantId,
          warehouseId: movement.warehouseId,
        });
      }
      if (qtyDelta <= 0) {
        throw new ValidationError(`A ${movement.type} movement must increase on_hand`, {
          variantId: movement.variantId,
          qtyDelta,
        });
      }
      avgUnitCostAfter = weightedAverageCost(
        state.onHand,
        state.avgUnitCost,
        qtyDelta,
        movement.unitCost,
      );
    }

    planned.push({
      movement,
      state,
      onHandAfter,
      reservedAfter,
      inTransitAfter,
      avgUnitCostAfter,
    });

    // Carry the result forward for the next movement on this same row.
    state.onHand = onHandAfter;
    state.reserved = reservedAfter;
    state.inTransit = inTransitAfter;
    state.avgUnitCost = avgUnitCostAfter;
  }

  // 5a. Write the final state of each locked row.
  for (const state of states.values()) {
    await tx
      .update(stockItems)
      .set({
        onHand: state.onHand,
        reserved: state.reserved,
        inTransit: state.inTransit,
        avgUnitCost: toMoneyString(state.avgUnitCost),
      })
      .where(eq(stockItems.id, state.id));
  }

  // 5b. Append the ledger rows. Insert-only, forever.
  const entryIds: number[] = [];
  for (const entry of planned) {
    const [res] = await tx.insert(stockLedger).values({
      variantId: entry.movement.variantId,
      warehouseId: entry.movement.warehouseId,
      movementType: entry.movement.type,
      qtyDelta: entry.movement.qtyDelta ?? 0,
      reservedDelta: entry.movement.reservedDelta ?? 0,
      inTransitDelta: entry.movement.inTransitDelta ?? 0,
      onHandAfter: entry.onHandAfter,
      reservedAfter: entry.reservedAfter,
      inTransitAfter: entry.inTransitAfter,
      unitCost:
        COST_BEARING_TYPES.has(entry.movement.type) && entry.movement.unitCost !== undefined
          ? toMoneyString(entry.movement.unitCost)
          : null,
      avgUnitCostAfter: toMoneyString(entry.avgUnitCostAfter),
      refType: entry.movement.refType ?? null,
      refId: entry.movement.refId ?? null,
      reason: entry.movement.reason ?? null,
      correlationId,
      userId: ctx.userId ?? null,
    });
    entryIds.push(res.insertId);
  }

  const entries = await tx
    .select()
    .from(stockLedger)
    .where(sql`${stockLedger.id} in ${entryIds}`)
    .orderBy(stockLedger.id);

  const items = await tx
    .select()
    .from(stockItems)
    .where(sql`${stockItems.id} in ${[...states.values()].map((s) => s.id)}`);

  return { correlationId, entries, items };
}

import type {
  CreateAdjustmentBody,
  CreateReceiptBody,
  CreateReservationBody,
  CreateTransferBody,
  LedgerQuery,
  LedgerRow,
  MovementResult,
  Paginated,
  StockItem,
  StockLevelQuery,
  StockLevelRow,
  StockReservation,
} from '@inventory/shared';
import { db } from '../../db/client';
import type { stockItems, stockLedger, stockReservations } from '../../db/schema/index';
import { withAudit, type AuditContext } from '../../lib/audit';
import { NotFoundError, ValidationError } from '../../lib/errors';
import { Decimal, toMoneyString } from '../../lib/money';
import * as catalogRepo from '../catalog/repo';
import * as repo from './repo';
import { applyMovements, type StockMovement } from './stock-movement.service';

/**
 * Business rules and transactions. Every stock change here is expressed as
 * movements handed to applyMovements() — this file never touches stock_items or
 * stock_ledger itself (hard rule 2).
 */

function nowSql(): string {
  return new Date().toISOString().slice(0, 23).replace('T', ' ');
}

function toStockItem(row: typeof stockItems.$inferSelect): StockItem {
  return {
    id: row.id,
    variantId: row.variantId,
    warehouseId: row.warehouseId,
    onHand: row.onHand,
    reserved: row.reserved,
    inTransit: row.inTransit,
    available: row.onHand - row.reserved,
    projected: row.onHand - row.reserved + row.inTransit,
    avgUnitCost: row.avgUnitCost,
    stockValue: toMoneyString(new Decimal(row.avgUnitCost).times(row.onHand)),
    updatedAt: row.updatedAt,
  };
}

function toMovementResult(result: {
  correlationId: string;
  entries: (typeof stockLedger.$inferSelect)[];
  items: (typeof stockItems.$inferSelect)[];
}): MovementResult {
  return {
    correlationId: result.correlationId,
    entries: result.entries,
    items: result.items.map(toStockItem),
  };
}

function toReservation(row: typeof stockReservations.$inferSelect): StockReservation {
  return {
    id: row.id,
    variantId: row.variantId,
    warehouseId: row.warehouseId,
    qty: row.qty,
    qtyReleased: row.qtyReleased,
    qtyConsumed: row.qtyConsumed,
    status: row.status,
    refType: row.refType,
    refId: row.refId,
    createdAt: row.createdAt,
    closedAt: row.closedAt,
  };
}

/** Both must exist and be live before any movement is planned against them. */
async function assertWarehouse(warehouseId: number): Promise<void> {
  const warehouse = await catalogRepo.findWarehouseById(warehouseId);
  if (!warehouse) throw new NotFoundError('Warehouse', warehouseId);
  if (warehouse.isArchived) {
    throw new ValidationError('Cannot move stock in an archived warehouse', { warehouseId });
  }
}

async function assertVariants(variantIds: readonly number[]): Promise<void> {
  const seen = new Set<number>();
  for (const variantId of variantIds) {
    if (seen.has(variantId)) continue;
    seen.add(variantId);

    const variant = await catalogRepo.findVariantById(variantId);
    if (!variant) throw new NotFoundError('Variant', variantId);
    if (variant.isArchived) {
      throw new ValidationError('Cannot move stock for an archived variant', { variantId });
    }
  }
}

/* ------------------------------------------------------------ adjustments */

/**
 * Manual correction with a mandatory reason. Signed deltas: negative writes
 * stock off, positive writes it on.
 */
export async function createAdjustment(
  input: CreateAdjustmentBody,
  ctx: AuditContext,
): Promise<MovementResult> {
  await assertWarehouse(input.warehouseId);
  await assertVariants(input.lines.map((l) => l.variantId));

  const movements: StockMovement[] = input.lines.map((line) => ({
    variantId: line.variantId,
    warehouseId: input.warehouseId,
    type: 'adjustment',
    qtyDelta: line.qtyDelta,
    refType: input.refType ?? 'manual_adjustment',
    refId: input.refId ?? null,
    reason: input.reason,
  }));

  const result = await db.transaction(async (tx) =>
    withAudit(
      tx,
      {
        entityType: 'stock_adjustment',
        action: 'execute',
        entityIdFrom: (r: Awaited<ReturnType<typeof applyMovements>>) => r.correlationId,
        afterFrom: (r) => ({
          correlationId: r.correlationId,
          warehouseId: input.warehouseId,
          reason: input.reason,
          lines: input.lines,
        }),
        context: ctx,
      },
      (t) => applyMovements(t, movements, { userId: ctx.userId }),
    ),
  );

  return toMovementResult(result);
}

/* -------------------------------------------------------------- receiving */

/**
 * Receiving without a purchase order. Each line carries its own unit cost, which
 * is what moves the weighted average — see weightedAverageCost().
 */
export async function createReceipt(
  input: CreateReceiptBody,
  ctx: AuditContext,
): Promise<MovementResult> {
  await assertWarehouse(input.warehouseId);
  await assertVariants(input.lines.map((l) => l.variantId));

  for (const line of input.lines) {
    if (new Decimal(line.unitCost).isNegative()) {
      throw new ValidationError('Unit cost cannot be negative', { variantId: line.variantId });
    }
  }

  const movements: StockMovement[] = input.lines.map((line) => ({
    variantId: line.variantId,
    warehouseId: input.warehouseId,
    type: 'receipt',
    qtyDelta: line.qty,
    unitCost: line.unitCost,
    refType: input.refType ?? 'manual_receipt',
    refId: input.refId ?? null,
    reason: input.reason ?? null,
  }));

  const result = await db.transaction(async (tx) =>
    withAudit(
      tx,
      {
        entityType: 'stock_receipt',
        action: 'execute',
        entityIdFrom: (r: Awaited<ReturnType<typeof applyMovements>>) => r.correlationId,
        afterFrom: (r) => ({
          correlationId: r.correlationId,
          warehouseId: input.warehouseId,
          lines: input.lines,
        }),
        context: ctx,
      },
      (t) => applyMovements(t, movements, { userId: ctx.userId }),
    ),
  );

  return toMovementResult(result);
}

/* -------------------------------------------------------------- transfers */

/**
 * Warehouse-to-warehouse transfer. Both legs go into ONE applyMovements() call
 * so they share a transaction, a correlation id and a single lock ordering —
 * stock can never be in flight between the two updates.
 *
 * The receiving side is valued at the source's current average cost, so moving
 * stock between warehouses does not invent or destroy value.
 */
export async function createTransfer(
  input: CreateTransferBody,
  ctx: AuditContext,
): Promise<MovementResult> {
  await assertWarehouse(input.fromWarehouseId);
  await assertWarehouse(input.toWarehouseId);
  await assertVariants(input.lines.map((l) => l.variantId));

  const movements: StockMovement[] = [];

  for (const line of input.lines) {
    const source = await repo.findStockItem(line.variantId, input.fromWarehouseId);
    const unitCost = source?.avgUnitCost ?? '0.0000';

    movements.push({
      variantId: line.variantId,
      warehouseId: input.fromWarehouseId,
      type: 'transfer_out',
      qtyDelta: -line.qty,
      refType: 'transfer',
      reason: input.reason,
    });

    // The inbound leg is a receipt-shaped movement so the destination's average
    // cost absorbs the incoming units at the value they left with.
    movements.push({
      variantId: line.variantId,
      warehouseId: input.toWarehouseId,
      type: 'transfer_in',
      qtyDelta: line.qty,
      unitCost,
      refType: 'transfer',
      reason: input.reason,
    });
  }

  const result = await db.transaction(async (tx) =>
    withAudit(
      tx,
      {
        entityType: 'stock_transfer',
        action: 'execute',
        entityIdFrom: (r: Awaited<ReturnType<typeof applyMovements>>) => r.correlationId,
        afterFrom: (r) => ({
          correlationId: r.correlationId,
          from: input.fromWarehouseId,
          to: input.toWarehouseId,
          lines: input.lines,
          reason: input.reason,
        }),
        context: ctx,
      },
      (t) => applyMovements(t, movements, { userId: ctx.userId }),
    ),
  );

  return toMovementResult(result);
}

/* ----------------------------------------------------------- reservations */

/** What reserveStock's audited unit of work produces. */
interface ReservedResult {
  reservationId: number;
  result: Awaited<ReturnType<typeof applyMovements>>;
}

/**
 * Reserves available stock. `reserved` rises, `on_hand` does not — the units are
 * still physically present, they are just spoken for. Orders (phase 6) call this
 * on confirm.
 */
export async function reserveStock(
  input: CreateReservationBody,
  ctx: AuditContext,
): Promise<{ reservation: StockReservation; movement: MovementResult }> {
  await assertWarehouse(input.warehouseId);
  await assertVariants([input.variantId]);

  const { reservationId, result } = await db.transaction(async (tx) =>
    withAudit(
      tx,
      {
        entityType: 'stock_reservation',
        action: 'create',
        entityIdFrom: (r: ReservedResult) => r.reservationId,
        afterFrom: (r: ReservedResult) => ({
          id: r.reservationId,
          variantId: input.variantId,
          warehouseId: input.warehouseId,
          qty: input.qty,
          refType: input.refType,
          refId: input.refId,
          correlationId: r.result.correlationId,
        }),
        context: ctx,
      },
      async (t): Promise<ReservedResult> => {
        const applied = await applyMovements(
          t,
          [
            {
              variantId: input.variantId,
              warehouseId: input.warehouseId,
              type: 'reservation',
              reservedDelta: input.qty,
              refType: input.refType,
              refId: input.refId,
            },
          ],
          { userId: ctx.userId },
        );

        const id = await repo.insertReservation(
          {
            variantId: input.variantId,
            warehouseId: input.warehouseId,
            qty: input.qty,
            refType: input.refType,
            refId: input.refId,
            userId: ctx.userId ?? null,
          },
          t,
        );

        return { reservationId: id, result: applied };
      },
    ),
  );

  const reservation = await repo.findReservationById(reservationId);
  return {
    reservation: toReservation(reservation!),
    movement: toMovementResult(result),
  };
}

/** Releases some or all of an open reservation back into available stock. */
export async function releaseReservation(
  reservationId: number,
  qty: number | undefined,
  reason: string | undefined,
  ctx: AuditContext,
): Promise<{ reservation: StockReservation; movement: MovementResult }> {
  const result = await db.transaction(async (tx) => {
    const reservation = await repo.lockReservation(reservationId, tx);
    if (!reservation) throw new NotFoundError('Reservation', reservationId);

    const outstanding = reservation.qty - reservation.qtyReleased - reservation.qtyConsumed;
    if (outstanding <= 0) {
      throw new ValidationError('This reservation has nothing left to release', {
        reservationId,
      });
    }

    const releaseQty = qty ?? outstanding;
    if (releaseQty > outstanding) {
      throw new ValidationError(
        `Cannot release ${releaseQty}; only ${outstanding} is still reserved`,
        { reservationId, outstanding },
      );
    }

    const released = reservation.qtyReleased + releaseQty;
    const stillOpen = reservation.qty - released - reservation.qtyConsumed;

    return withAudit(
      tx,
      {
        entityType: 'stock_reservation',
        action: 'execute',
        entityId: reservationId,
        before: {
          qtyReleased: reservation.qtyReleased,
          status: reservation.status,
        },
        after: {
          qtyReleased: released,
          releasedNow: releaseQty,
          status: stillOpen === 0 ? 'released' : 'partially_released',
          reason: reason ?? null,
        },
        context: ctx,
      },
      async (t) => {
        const applied = await applyMovements(
          t,
          [
            {
              variantId: reservation.variantId,
              warehouseId: reservation.warehouseId,
              type: 'release',
              reservedDelta: -releaseQty,
              refType: reservation.refType,
              refId: reservation.refId,
              reason: reason ?? null,
            },
          ],
          { userId: ctx.userId },
        );

        await repo.updateReservation(
          reservationId,
          {
            qtyReleased: released,
            status: stillOpen === 0 ? 'released' : 'partially_released',
            closedAt: stillOpen === 0 ? nowSql() : null,
          },
          t,
        );

        return applied;
      },
    );
  });

  const reservation = await repo.findReservationById(reservationId);
  return {
    reservation: toReservation(reservation!),
    movement: toMovementResult(result),
  };
}

export async function listReservationsByRef(
  refType: string,
  refId: string,
): Promise<StockReservation[]> {
  const rows = await repo.listReservationsByRef(refType, refId);
  return rows.map(toReservation);
}

/* --------------------------------------------------------------- querying */

export async function listStockLevels(
  query: StockLevelQuery,
): Promise<Paginated<StockLevelRow>> {
  const { rows, total } = await repo.listStockLevels({
    variantId: query.variantId,
    productId: query.productId,
    warehouseId: query.warehouseId,
    search: query.search,
    onlyInStock: query.onlyInStock,
    includeArchived: query.includeArchived,
    page: query.page,
    pageSize: query.pageSize,
    sort: query.sort,
    order: query.order,
  });

  return {
    data: rows.map((row) => ({
      ...row,
      available: row.onHand - row.reserved,
      projected: row.onHand - row.reserved + row.inTransit,
      stockValue: toMoneyString(new Decimal(row.avgUnitCost).times(row.onHand)),
    })),
    meta: {
      page: query.page,
      pageSize: query.pageSize,
      total,
      totalPages: Math.max(1, Math.ceil(total / query.pageSize)),
    },
  };
}

export async function getVariantStock(variantId: number): Promise<StockItem[]> {
  const variant = await catalogRepo.findVariantById(variantId);
  if (!variant) throw new NotFoundError('Variant', variantId);

  const rows = await repo.listStockForVariant(variantId);
  return rows.map(toStockItem);
}

export async function listLedger(query: LedgerQuery): Promise<Paginated<LedgerRow>> {
  const { rows, total } = await repo.listLedger({
    variantId: query.variantId,
    productId: query.productId,
    warehouseId: query.warehouseId,
    movementType: query.movementType,
    refType: query.refType,
    refId: query.refId,
    correlationId: query.correlationId,
    userId: query.userId,
    from: query.from,
    to: query.to,
    page: query.page,
    pageSize: query.pageSize,
    order: query.order,
  });

  return {
    data: rows as LedgerRow[],
    meta: {
      page: query.page,
      pageSize: query.pageSize,
      total,
      totalPages: Math.max(1, Math.ceil(total / query.pageSize)),
    },
  };
}

/**
 * Ledger-versus-stock_items reconciliation. Phase 11 runs this nightly; exposing
 * it now means the invariant can be checked at any time.
 */
export async function reconcile() {
  const drift = await repo.findLedgerDrift();
  return { ok: drift.length === 0, drift };
}

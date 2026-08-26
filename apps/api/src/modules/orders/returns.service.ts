import type {
  CancelLineInput,
  CreateReturnBody,
  Order,
  OrderStatus,
  Paginated,
  ReturnQuery,
  ReturnRecord,
} from '@inventory/shared';
import { asc, count, desc, eq, like } from 'drizzle-orm';
import { db, type DbOrTx } from '../../db/client';
import {
  orders,
  productVariants,
  returnLines,
  returns,
  users,
  warehouses,
} from '../../db/schema/index';
import { combine } from '../catalog/repo';
import * as catalogRepo from '../catalog/repo';
import { withAudit, type AuditContext } from '../../lib/audit';
import { NotFoundError, ValidationError } from '../../lib/errors';
import { Decimal, sumMoney, toMoneyString } from '../../lib/money';
import { applyMovements, type StockMovement } from '../inventory/stock-movement.service';
import * as repo from './repo';
import { loadOrder } from './service';

/**
 * Cancellations and returns.
 *
 * Cancelling releases a reservation: `reserved` falls, `on_hand` is untouched.
 * Returning brings units back after dispatch, and what happens depends on the
 * condition they arrived in.
 */

function nowSql(): string {
  return new Date().toISOString().slice(0, 23).replace('T', ' ');
}

/* --------------------------------------------------- partial cancellation */

/**
 * Cancels specific quantities on specific lines, releasing exactly that much
 * reservation. Anything already dispatched has physically left and cannot be
 * cancelled — it comes back only through a return.
 */
export async function cancelOrderLines(
  orderId: number,
  lines: readonly CancelLineInput[],
  reason: string,
  ctx: AuditContext,
): Promise<Order> {
  await db.transaction(async (tx) => {
    const order = await repo.lockOrder(orderId, tx);
    if (!order) throw new NotFoundError('Order', orderId);

    if (order.status === 'cancelled' || order.status === 'returned') {
      throw new ValidationError('This order is already closed', { status: order.status });
    }

    const orderLines = await repo.listOrderLines(orderId, tx);
    const byId = new Map(orderLines.map((line) => [line.id, line]));

    const movements: StockMovement[] = [];
    /** qty planned per line within THIS request. */
    const planned = new Map<number, number>();

    for (const input of lines) {
      const line = byId.get(input.orderLineId);
      if (!line) {
        throw new ValidationError('That line does not belong to this order', {
          orderLineId: input.orderLineId,
        });
      }

      const alreadyPlanned = planned.get(line.id) ?? 0;
      // Only what has neither shipped nor already been cancelled can be cancelled.
      const cancellable =
        line.qtyOrdered - line.qtyDispatched - line.qtyCancelled - alreadyPlanned;

      if (input.qty > cancellable) {
        throw new ValidationError(
          `Cannot cancel ${input.qty}; only ${cancellable} is still cancellable on that line` +
            (line.qtyDispatched > 0
              ? ` (${line.qtyDispatched} already dispatched — use a return instead)`
              : ''),
          {
            orderLineId: line.id,
            cancellable,
            requested: input.qty,
            qtyDispatched: line.qtyDispatched,
          },
        );
      }

      planned.set(line.id, alreadyPlanned + input.qty);

      // Only a confirmed line holds a reservation to release; a draft holds none.
      const releasable = Math.min(input.qty, line.qtyReserved);
      if (releasable > 0) {
        movements.push({
          variantId: line.variantId,
          warehouseId: order.warehouseId,
          type: 'release',
          reservedDelta: -releasable,
          refType: 'order_line',
          refId: String(line.id),
          reason: `Cancelled on ${order.orderNumber}: ${reason}`,
        });
      }
    }

    await withAudit(
      tx,
      {
        entityType: 'order',
        action: 'execute',
        entityId: orderId,
        before: { status: order.status },
        after: { action: 'cancel_lines', reason, lines: [...planned.entries()] },
        context: ctx,
      },
      async (t) => {
        if (movements.length > 0) await applyMovements(t, movements, { userId: ctx.userId });

        const settled = orderLines.map((line) => {
          const cancelledNow = planned.get(line.id) ?? 0;
          return {
            ...line,
            qtyCancelled: line.qtyCancelled + cancelledNow,
            qtyReserved: Math.max(0, line.qtyReserved - cancelledNow),
          };
        });

        for (const line of settled) {
          if (!planned.has(line.id)) continue;
          await repo.updateOrderLine(
            line.id,
            { qtyCancelled: line.qtyCancelled, qtyReserved: line.qtyReserved },
            t,
          );
        }

        // Everything accounted for and nothing shipped means the order is
        // wholly cancelled; otherwise the remaining state stands.
        const allSettled = settled.every(
          (line) => line.qtyDispatched + line.qtyCancelled >= line.qtyOrdered,
        );
        const anyDispatched = settled.some((line) => line.qtyDispatched > 0);

        if (allSettled && !anyDispatched) {
          await repo.updateOrder(
            orderId,
            { status: 'cancelled', cancelledAt: nowSql(), cancelReason: reason },
            t,
          );
        } else if (allSettled && anyDispatched) {
          await repo.updateOrder(orderId, { status: 'dispatched', dispatchedAt: nowSql() }, t);
        }
      },
    );
  });

  return loadOrder(orderId);
}

/* ----------------------------------------------------------------- returns */

async function nextRmaSequence(year: number, tx: DbOrTx): Promise<number> {
  const rows = await tx
    .select({ value: count() })
    .from(returns)
    .where(like(returns.rmaNumber, `RMA-${year}-%`));
  return (rows[0]?.value ?? 0) + 1;
}

/** Derived from the line quantities once a return has been booked. */
function deriveReturnStatus(
  lines: { qtyDispatched: number; qtyReturned: number }[],
  current: OrderStatus,
): OrderStatus {
  const anyReturned = lines.some((line) => line.qtyReturned > 0);
  if (!anyReturned) return current;

  const allReturned = lines.every(
    (line) => line.qtyDispatched > 0 && line.qtyReturned >= line.qtyDispatched,
  );
  return allReturned ? 'returned' : 'partially_returned';
}

/**
 * Books a return against a dispatched order.
 *
 * Per CLAUDE.md:
 *   return(n) sellable  on_hand += n, ledger type `return`
 *   return(n) damaged   no on-hand change, ledger type `write_off`
 *
 * A damaged return is recorded as TWO movements — `return` +n then `write_off`
 * -n — rather than one zero-quantity row. The net on-hand change is nil exactly
 * as specified, but this way the ledger states how many units came back and how
 * many were scrapped. A single row with qty_delta 0 would record the event and
 * lose the quantity.
 *
 * A `missing` unit never arrived, so it moves no stock at all; it exists only to
 * record the refund.
 */
export async function createReturn(
  orderId: number,
  input: CreateReturnBody,
  ctx: AuditContext,
): Promise<ReturnRecord> {
  const returnId = await db.transaction(async (tx) => {
    const order = await repo.lockOrder(orderId, tx);
    if (!order) throw new NotFoundError('Order', orderId);

    if (order.status === 'draft' || order.status === 'confirmed') {
      throw new ValidationError('Nothing has been dispatched on this order yet', {
        status: order.status,
      });
    }
    if (order.status === 'cancelled') {
      throw new ValidationError('Cannot return against a cancelled order');
    }

    const warehouseId = input.warehouseId ?? order.warehouseId;
    const warehouse = await catalogRepo.findWarehouseById(warehouseId, tx);
    if (!warehouse) throw new NotFoundError('Warehouse', warehouseId);
    if (warehouse.isArchived) {
      throw new ValidationError('Cannot restock into an archived warehouse');
    }

    const orderLines = await repo.listOrderLines(orderId, tx);
    const byId = new Map(orderLines.map((line) => [line.id, line]));

    const movements: StockMovement[] = [];
    const plannedLines: {
      orderLineId: number;
      variantId: number;
      qty: number;
      condition: (typeof input.lines)[number]['condition'];
      restocked: boolean;
      refundAmount: string;
      cogsUnit: string | null;
      notes: string | null;
    }[] = [];
    const planned = new Map<number, number>();

    for (const line of input.lines) {
      const orderLine = byId.get(line.orderLineId);
      if (!orderLine) {
        throw new ValidationError('That line does not belong to this order', {
          orderLineId: line.orderLineId,
        });
      }

      const alreadyPlanned = planned.get(orderLine.id) ?? 0;
      // qty_returned <= qty_dispatched, always.
      const returnable = orderLine.qtyDispatched - orderLine.qtyReturned - alreadyPlanned;

      if (line.qty > returnable) {
        throw new ValidationError(
          `Cannot return ${line.qty}; only ${returnable} of that line has been dispatched and not yet returned`,
          {
            orderLineId: orderLine.id,
            returnable,
            requested: line.qty,
            qtyDispatched: orderLine.qtyDispatched,
            qtyReturned: orderLine.qtyReturned,
          },
        );
      }

      planned.set(orderLine.id, alreadyPlanned + line.qty);

      const refund =
        line.refundAmount === undefined
          ? toMoneyString(new Decimal(orderLine.unitPrice).times(line.qty))
          : toMoneyString(line.refundAmount);

      if (line.condition === 'sellable') {
        // Comes back at the cost it left at, so restocking does not invent value.
        movements.push({
          variantId: orderLine.variantId,
          warehouseId,
          type: 'return',
          qtyDelta: line.qty,
          unitCost: orderLine.cogsUnit ?? undefined,
          refType: 'order_line',
          refId: String(orderLine.id),
          reason: `Return on ${order.orderNumber}: ${input.reason}`,
        });
      } else if (line.condition === 'damaged') {
        movements.push({
          variantId: orderLine.variantId,
          warehouseId,
          type: 'return',
          qtyDelta: line.qty,
          unitCost: orderLine.cogsUnit ?? undefined,
          refType: 'order_line',
          refId: String(orderLine.id),
          reason: `Damaged return on ${order.orderNumber}: ${input.reason}`,
        });
        movements.push({
          variantId: orderLine.variantId,
          warehouseId,
          type: 'write_off',
          qtyDelta: -line.qty,
          refType: 'order_line',
          refId: String(orderLine.id),
          reason: `Scrapped on receipt from ${order.orderNumber}: ${input.reason}`,
        });
      }
      // `missing` moves no stock — nothing physically came back.

      plannedLines.push({
        orderLineId: orderLine.id,
        variantId: orderLine.variantId,
        qty: line.qty,
        condition: line.condition,
        restocked: line.condition === 'sellable',
        refundAmount: refund,
        cogsUnit: orderLine.cogsUnit,
        notes: line.notes ?? null,
      });
    }

    const year = new Date().getUTCFullYear();
    const sequence = await nextRmaSequence(year, tx);
    const rmaNumber = `RMA-${year}-${String(sequence).padStart(5, '0')}`;

    return withAudit(
      tx,
      {
        entityType: 'return',
        action: 'create',
        entityIdFrom: (newId: number) => newId,
        afterFrom: (newId: number) => ({ id: newId, rmaNumber, orderId, lines: plannedLines }),
        context: ctx,
      },
      async (t) => {
        // A return that only contains `missing` lines moves no stock, so there
        // may be nothing to apply — the RMA still exists for the refund.
        const correlationId =
          movements.length > 0
            ? (await applyMovements(t, movements, { userId: ctx.userId })).correlationId
            : crypto.randomUUID();

        const [res] = await t.insert(returns).values({
          rmaNumber,
          orderId,
          warehouseId,
          reason: input.reason,
          refundAmount: toMoneyString(
            sumMoney(plannedLines.map((line) => line.refundAmount)),
          ),
          correlationId,
          customerReference: input.customerReference ?? null,
          notes: input.notes ?? null,
          receivedBy: ctx.userId ?? null,
          closedAt: nowSql(),
        });
        const newReturnId = res.insertId;

        await t.insert(returnLines).values(
          plannedLines.map((line) => ({ ...line, returnId: newReturnId })),
        );

        const settled = orderLines.map((line) => ({
          ...line,
          qtyReturned: line.qtyReturned + (planned.get(line.id) ?? 0),
        }));

        for (const line of settled) {
          if (!planned.has(line.id)) continue;
          await repo.updateOrderLine(line.id, { qtyReturned: line.qtyReturned }, t);
        }

        const status = deriveReturnStatus(settled, order.status);
        if (status !== order.status) {
          await repo.updateOrder(orderId, { status }, t);
        }

        return newReturnId;
      },
    );
  });

  return loadReturn(returnId);
}

export async function loadReturn(id: number, tx: DbOrTx = db): Promise<ReturnRecord> {
  const headers = await tx
    .select({
      record: returns,
      orderNumber: orders.orderNumber,
      warehouseCode: warehouses.code,
      receivedByName: users.name,
    })
    .from(returns)
    .innerJoin(orders, eq(orders.id, returns.orderId))
    .innerJoin(warehouses, eq(warehouses.id, returns.warehouseId))
    .leftJoin(users, eq(users.id, returns.receivedBy))
    .where(eq(returns.id, id))
    .limit(1);

  const header = headers[0];
  if (!header) throw new NotFoundError('Return', id);

  const lines = await tx
    .select({
      id: returnLines.id,
      orderLineId: returnLines.orderLineId,
      variantId: returnLines.variantId,
      sku: productVariants.sku,
      qty: returnLines.qty,
      condition: returnLines.condition,
      restocked: returnLines.restocked,
      refundAmount: returnLines.refundAmount,
      cogsUnit: returnLines.cogsUnit,
      notes: returnLines.notes,
    })
    .from(returnLines)
    .innerJoin(productVariants, eq(productVariants.id, returnLines.variantId))
    .where(eq(returnLines.returnId, id))
    .orderBy(asc(returnLines.id));

  return {
    id: header.record.id,
    rmaNumber: header.record.rmaNumber,
    orderId: header.record.orderId,
    orderNumber: header.orderNumber,
    warehouseId: header.record.warehouseId,
    warehouseCode: header.warehouseCode,
    status: header.record.status,
    reason: header.record.reason,
    refundAmount: header.record.refundAmount,
    correlationId: header.record.correlationId,
    customerReference: header.record.customerReference,
    notes: header.record.notes,
    receivedBy: header.record.receivedBy,
    receivedByName: header.receivedByName,
    receivedAt: header.record.receivedAt,
    lines,
    totalQty: lines.reduce((sum, l) => sum + l.qty, 0),
    totalRestocked: lines
      .filter((l) => l.restocked)
      .reduce((sum, l) => sum + l.qty, 0),
  };
}

export async function getReturn(id: number): Promise<ReturnRecord> {
  return loadReturn(id);
}

export async function listReturns(query: ReturnQuery): Promise<Paginated<ReturnRecord>> {
  const where = combine([query.orderId ? eq(returns.orderId, query.orderId) : undefined]);
  const direction = query.order === 'asc' ? asc : desc;

  const rows = await db
    .select({ id: returns.id })
    .from(returns)
    .where(where)
    .orderBy(direction(returns.id))
    .limit(query.pageSize)
    .offset((query.page - 1) * query.pageSize);

  const totals = await db.select({ value: count() }).from(returns).where(where);
  const total = totals[0]?.value ?? 0;

  const data = await Promise.all(rows.map((row) => loadReturn(row.id)));

  return {
    data,
    meta: {
      page: query.page,
      pageSize: query.pageSize,
      total,
      totalPages: Math.max(1, Math.ceil(total / query.pageSize)),
    },
  };
}

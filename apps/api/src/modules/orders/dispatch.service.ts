import type {
  CreateShipmentBody,
  OrderStatus,
  Paginated,
  Shipment,
  ShipmentQuery,
} from '@inventory/shared';
import { and, asc, count, desc, eq, like } from 'drizzle-orm';
import { db, type DbOrTx } from '../../db/client';
import {
  orders,
  productVariants,
  shipmentLines,
  shipments,
  users,
  warehouses,
} from '../../db/schema/index';
import { combine } from '../catalog/repo';
import { withAudit, type AuditContext } from '../../lib/audit';
import { NotFoundError, ValidationError } from '../../lib/errors';
import { Decimal, sumMoney, toMoneyString } from '../../lib/money';
import * as inventoryRepo from '../inventory/repo';
import { applyMovements, type StockMovement } from '../inventory/stock-movement.service';
import * as repo from './repo';
import { assertTransition, loadOrder } from './service';

/**
 * Dispatch: the point where a reservation becomes a sale.
 *
 *   on_hand  -= n
 *   reserved -= n
 *
 * both in ONE movement of type `sale`, so the two can never be observed out of
 * step. The average cost is deliberately NOT touched — selling stock does not
 * change what the remaining stock cost.
 */

function nowSql(): string {
  return new Date().toISOString().slice(0, 23).replace('T', ' ');
}

function toSqlTimestamp(iso: string): string {
  return new Date(iso).toISOString().slice(0, 23).replace('T', ' ');
}

/** Derived from the line quantities, never set by hand. */
function deriveStatus(
  lines: { qtyOrdered: number; qtyDispatched: number; qtyCancelled: number }[],
): OrderStatus {
  const settled = lines.every(
    (line) => line.qtyDispatched + line.qtyCancelled >= line.qtyOrdered,
  );
  if (settled) return 'dispatched';
  return lines.some((line) => line.qtyDispatched > 0) ? 'partially_dispatched' : 'confirmed';
}

/** Sequence is per year, scoped by the number prefix. */
async function nextShipmentSequence(year: number, tx: DbOrTx): Promise<number> {
  const rows = await tx
    .select({ value: count() })
    .from(shipments)
    .where(like(shipments.shipmentNumber, `SH-${year}-%`));
  return (rows[0]?.value ?? 0) + 1;
}

/**
 * Creates a shipment against a confirmed order.
 *
 * Per line:
 *  - one `sale` movement takes n off on_hand AND off reserved
 *  - `cogs_unit` is snapshotted from the CURRENT avg_unit_cost onto the order
 *    line if it is not already set (hard rule 8). Once written it is never
 *    recalculated, so a later receipt that moves the average cannot change what
 *    this order cost.
 *
 * Partial dispatch is the normal case: a line may ship across as many parcels as
 * it takes, and the order status follows from the line quantities.
 */
export async function createShipment(
  orderId: number,
  input: CreateShipmentBody,
  ctx: AuditContext,
): Promise<Shipment> {
  const shipmentId = await db.transaction(async (tx) => {
    const order = await repo.lockOrder(orderId, tx);
    if (!order) throw new NotFoundError('Order', orderId);

    if (order.status !== 'confirmed' && order.status !== 'partially_dispatched') {
      throw new ValidationError('Only a confirmed order can be dispatched', {
        status: order.status,
      });
    }

    const lines = await repo.listOrderLines(orderId, tx);
    const byId = new Map(lines.map((line) => [line.id, line]));

    const movements: StockMovement[] = [];
    const plannedLines: {
      orderLineId: number;
      variantId: number;
      qty: number;
      cogsUnit: string;
    }[] = [];
    /** qty planned per order line within THIS request. */
    const planned = new Map<number, number>();
    /** cogs_unit to write onto each order line that does not have one yet. */
    const cogsToSet = new Map<number, string>();

    for (const inputLine of input.lines) {
      const line = byId.get(inputLine.orderLineId);
      if (!line) {
        throw new ValidationError('That line does not belong to this order', {
          orderLineId: inputLine.orderLineId,
        });
      }

      const alreadyPlanned = planned.get(line.id) ?? 0;
      const outstanding =
        line.qtyOrdered - line.qtyDispatched - line.qtyCancelled - alreadyPlanned;

      if (inputLine.qty > outstanding) {
        throw new ValidationError(
          `Cannot dispatch ${inputLine.qty}; only ${outstanding} is still outstanding on that line`,
          { orderLineId: line.id, outstanding, requested: inputLine.qty },
        );
      }

      planned.set(line.id, alreadyPlanned + inputLine.qty);

      // Hard rule 8: snapshot COGS at dispatch from the average cost in force
      // right now, and only if the line does not already carry one.
      let cogsUnit = line.cogsUnit ?? cogsToSet.get(line.id) ?? null;
      if (cogsUnit === null) {
        const stock = await inventoryRepo.findStockItem(line.variantId, order.warehouseId, tx);
        cogsUnit = stock?.avgUnitCost ?? '0.0000';
        cogsToSet.set(line.id, cogsUnit);
      }

      movements.push({
        variantId: line.variantId,
        warehouseId: order.warehouseId,
        type: 'sale',
        qtyDelta: -inputLine.qty,
        reservedDelta: -inputLine.qty,
        refType: 'order_line',
        refId: String(line.id),
        reason: `Dispatched ${order.orderNumber}`,
      });

      plannedLines.push({
        orderLineId: line.id,
        variantId: line.variantId,
        qty: inputLine.qty,
        cogsUnit,
      });
    }

    const year = new Date().getUTCFullYear();
    const sequence = await nextShipmentSequence(year, tx);
    const shipmentNumber = `SH-${year}-${String(sequence).padStart(5, '0')}`;

    return withAudit(
      tx,
      {
        entityType: 'shipment',
        action: 'create',
        entityIdFrom: (newId: number) => newId,
        afterFrom: (newId: number) => ({
          id: newId,
          shipmentNumber,
          orderId,
          lines: plannedLines,
        }),
        context: ctx,
      },
      async (t) => {
        const applied = await applyMovements(t, movements, { userId: ctx.userId });

        const [res] = await t.insert(shipments).values({
          shipmentNumber,
          orderId,
          warehouseId: order.warehouseId,
          carrier: input.carrier ?? null,
          trackingNumber: input.trackingNumber ?? null,
          shippingCost: input.shippingCost ? toMoneyString(input.shippingCost) : null,
          correlationId: applied.correlationId,
          notes: input.notes ?? null,
          dispatchedBy: ctx.userId ?? null,
        });
        const newShipmentId = res.insertId;

        await t.insert(shipmentLines).values(
          plannedLines.map((line) => ({
            shipmentId: newShipmentId,
            orderLineId: line.orderLineId,
            variantId: line.variantId,
            qty: line.qty,
            cogsUnit: line.cogsUnit,
          })),
        );

        // Update the order lines, then derive the order status from them.
        const settled = lines.map((line) => {
          const dispatchedNow = planned.get(line.id) ?? 0;
          return {
            ...line,
            qtyDispatched: line.qtyDispatched + dispatchedNow,
            qtyReserved: Math.max(0, line.qtyReserved - dispatchedNow),
          };
        });

        for (const line of settled) {
          if (!planned.has(line.id)) continue;
          await repo.updateOrderLine(
            line.id,
            {
              qtyDispatched: line.qtyDispatched,
              qtyReserved: line.qtyReserved,
              // Written once; a line that already had a cogs_unit keeps it.
              ...(cogsToSet.has(line.id) ? { cogsUnit: cogsToSet.get(line.id)! } : {}),
            },
            t,
          );
        }

        const status = deriveStatus(settled);
        assertTransition(order.status, status);

        await repo.updateOrder(
          orderId,
          {
            status,
            dispatchedAt: status === 'dispatched' ? nowSql() : order.dispatchedAt,
          },
          t,
        );

        return newShipmentId;
      },
    );
  });

  return loadShipment(shipmentId);
}

export async function loadShipment(id: number, tx: DbOrTx = db): Promise<Shipment> {
  const headers = await tx
    .select({
      shipment: shipments,
      orderNumber: orders.orderNumber,
      warehouseCode: warehouses.code,
      dispatchedByName: users.name,
    })
    .from(shipments)
    .innerJoin(orders, eq(orders.id, shipments.orderId))
    .innerJoin(warehouses, eq(warehouses.id, shipments.warehouseId))
    .leftJoin(users, eq(users.id, shipments.dispatchedBy))
    .where(eq(shipments.id, id))
    .limit(1);

  const header = headers[0];
  if (!header) throw new NotFoundError('Shipment', id);

  const rawLines = await tx
    .select({
      id: shipmentLines.id,
      orderLineId: shipmentLines.orderLineId,
      variantId: shipmentLines.variantId,
      sku: productVariants.sku,
      qty: shipmentLines.qty,
      cogsUnit: shipmentLines.cogsUnit,
    })
    .from(shipmentLines)
    .innerJoin(productVariants, eq(productVariants.id, shipmentLines.variantId))
    .where(eq(shipmentLines.shipmentId, id))
    .orderBy(asc(shipmentLines.id));

  const lines = rawLines.map((line) => ({
    ...line,
    lineCogs: toMoneyString(new Decimal(line.cogsUnit).times(line.qty)),
  }));

  return {
    id: header.shipment.id,
    shipmentNumber: header.shipment.shipmentNumber,
    orderId: header.shipment.orderId,
    orderNumber: header.orderNumber,
    warehouseId: header.shipment.warehouseId,
    warehouseCode: header.warehouseCode,
    status: header.shipment.status,
    carrier: header.shipment.carrier,
    trackingNumber: header.shipment.trackingNumber,
    shippingCost: header.shipment.shippingCost,
    correlationId: header.shipment.correlationId,
    notes: header.shipment.notes,
    dispatchedBy: header.shipment.dispatchedBy,
    dispatchedByName: header.dispatchedByName,
    dispatchedAt: header.shipment.dispatchedAt,
    deliveredAt: header.shipment.deliveredAt,
    lines,
    totalQty: lines.reduce((sum, l) => sum + l.qty, 0),
    totalCogs: toMoneyString(sumMoney(lines.map((l) => l.lineCogs))),
  };
}

export async function getShipment(id: number): Promise<Shipment> {
  return loadShipment(id);
}

export async function listShipments(query: ShipmentQuery): Promise<Paginated<Shipment>> {
  const where = combine([
    query.orderId ? eq(shipments.orderId, query.orderId) : undefined,
    query.status ? eq(shipments.status, query.status) : undefined,
  ]);

  const direction = query.order === 'asc' ? asc : desc;

  const rows = await db
    .select({ id: shipments.id })
    .from(shipments)
    .where(where)
    .orderBy(direction(shipments.id))
    .limit(query.pageSize)
    .offset((query.page - 1) * query.pageSize);

  const totals = await db.select({ value: count() }).from(shipments).where(where);
  const total = totals[0]?.value ?? 0;

  const data = await Promise.all(rows.map((row) => loadShipment(row.id)));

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

/**
 * Marks a shipment delivered. When every shipment on the order is delivered and
 * nothing is left to send, the order becomes `delivered` too.
 */
export async function markDelivered(
  shipmentId: number,
  deliveredAt: string | null | undefined,
  ctx: AuditContext,
): Promise<Shipment> {
  await db.transaction(async (tx) => {
    const rows = await tx
      .select()
      .from(shipments)
      .where(eq(shipments.id, shipmentId))
      .for('update')
      .limit(1);
    const shipment = rows[0];
    if (!shipment) throw new NotFoundError('Shipment', shipmentId);

    if (shipment.status === 'delivered') return;

    const stamp = deliveredAt ? toSqlTimestamp(deliveredAt) : nowSql();

    await withAudit(
      tx,
      {
        entityType: 'shipment',
        action: 'update',
        entityId: shipmentId,
        before: { status: shipment.status },
        after: { status: 'delivered', deliveredAt: stamp },
        context: ctx,
      },
      async (t) => {
        await t
          .update(shipments)
          .set({ status: 'delivered', deliveredAt: stamp })
          .where(eq(shipments.id, shipmentId));

        const order = await repo.lockOrder(shipment.orderId, t);
        if (!order || order.status !== 'dispatched') return;

        const outstanding = await t
          .select({ value: count() })
          .from(shipments)
          .where(
            and(eq(shipments.orderId, shipment.orderId), eq(shipments.status, 'dispatched')),
          );

        if ((outstanding[0]?.value ?? 0) === 0) {
          await repo.updateOrder(
            shipment.orderId,
            { status: 'delivered', deliveredAt: stamp },
            t,
          );
        }
      },
    );
  });

  return loadShipment(shipmentId);
}

export { loadOrder };

import type {
  CreateOrderBody,
  Order,
  OrderLine,
  OrderLineInput,
  OrderListItem,
  OrderQuery,
  OrderStatus,
  Paginated,
  UpdateOrderBody,
} from '@inventory/shared';
import { ORDER_TRANSITIONS } from '@inventory/shared';
import { db, type DbOrTx } from '../../db/client';
import type { orders } from '../../db/schema/index';
import { withAudit, type AuditContext } from '../../lib/audit';
import {
  ConflictError,
  InvalidStateTransitionError,
  NotFoundError,
  ValidationError,
} from '../../lib/errors';
import { Decimal, sumMoney, toMoneyString } from '../../lib/money';
import * as catalogRepo from '../catalog/repo';
import * as listingsRepo from '../listings/repo';
import { applyMovements, type StockMovement } from '../inventory/stock-movement.service';
import * as repo from './repo';

/**
 * Order business rules.
 *
 * Every stock effect is expressed as movements handed to applyMovements()
 * (hard rule 2). Confirming reserves; dispatching converts a reservation into a
 * sale. This file never writes to stock_items or stock_ledger itself.
 */

function nowSql(): string {
  return new Date().toISOString().slice(0, 23).replace('T', ' ');
}

function toSqlTimestamp(iso: string): string {
  return new Date(iso).toISOString().slice(0, 23).replace('T', ' ');
}

function isDuplicateKey(err: unknown): boolean {
  return (err as { code?: string })?.code === 'ER_DUP_ENTRY';
}

export function assertTransition(from: OrderStatus, to: OrderStatus): void {
  if (!ORDER_TRANSITIONS[from].includes(to)) {
    throw new InvalidStateTransitionError(from, to, 'Order');
  }
}

/* ---------------------------------------------------------------- loading */

type RawLine = Awaited<ReturnType<typeof repo.listOrderLines>>[number];

function toOrderLine(line: RawLine): OrderLine {
  const gross = new Decimal(line.unitPrice).times(line.qtyOrdered);
  const lineTotal = gross.minus(new Decimal(line.lineDiscount));

  return {
    id: line.id,
    variantId: line.variantId,
    sku: line.sku,
    productName: line.productName,
    listingId: line.listingId,
    qtyOrdered: line.qtyOrdered,
    qtyReserved: line.qtyReserved,
    qtyDispatched: line.qtyDispatched,
    qtyCancelled: line.qtyCancelled,
    qtyReturned: line.qtyReturned,
    qtyOutstanding: line.qtyOrdered - line.qtyDispatched - line.qtyCancelled,
    unitPrice: line.unitPrice,
    lineDiscount: line.lineDiscount,
    cogsUnit: line.cogsUnit,
    lineTotal: toMoneyString(lineTotal),
    lineCogs:
      line.cogsUnit === null
        ? null
        : toMoneyString(new Decimal(line.cogsUnit).times(line.qtyDispatched)),
    notes: line.notes,
  };
}

export async function loadOrder(id: number, tx: DbOrTx = db): Promise<Order> {
  const header = await repo.findOrderById(id, tx);
  if (!header) throw new NotFoundError('Order', id);

  const rawLines = await repo.listOrderLines(id, tx);
  const lines = rawLines.map(toOrderLine);

  return {
    id: header.order.id,
    orderNumber: header.order.orderNumber,
    platformId: header.order.platformId,
    platformCode: header.platformCode,
    platformName: header.platformName,
    externalOrderId: header.order.externalOrderId,
    warehouseId: header.order.warehouseId,
    warehouseCode: header.warehouseCode,
    status: header.order.status,
    customerName: header.order.customerName,
    customerEmail: header.order.customerEmail,
    shippingAddress: header.order.shippingAddress,
    shippingCountry: header.order.shippingCountry,
    currency: header.order.currency,
    orderGross: header.order.orderGross,
    discounts: header.order.discounts,
    shippingCharged: header.order.shippingCharged,
    taxCharged: header.order.taxCharged,
    placedAt: header.order.placedAt,
    confirmedAt: header.order.confirmedAt,
    dispatchedAt: header.order.dispatchedAt,
    deliveredAt: header.order.deliveredAt,
    cancelledAt: header.order.cancelledAt,
    cancelReason: header.order.cancelReason,
    notes: header.order.notes,
    createdAt: header.order.createdAt,
    lines,
    totalOrdered: lines.reduce((sum, l) => sum + l.qtyOrdered, 0),
    totalReserved: lines.reduce((sum, l) => sum + l.qtyReserved, 0),
    totalDispatched: lines.reduce((sum, l) => sum + l.qtyDispatched, 0),
    totalCancelled: lines.reduce((sum, l) => sum + l.qtyCancelled, 0),
    totalReturned: lines.reduce((sum, l) => sum + l.qtyReturned, 0),
    totalCogs: toMoneyString(
      sumMoney(lines.map((l) => l.lineCogs ?? '0.0000')),
    ),
  };
}

export async function getOrder(id: number): Promise<Order> {
  return loadOrder(id);
}

/* --------------------------------------------------------------- creation */

/** Resolves each line's price, falling back to the platform listing. */
async function resolveLines(
  platformId: number,
  lines: readonly OrderLineInput[],
  tx: DbOrTx,
): Promise<
  {
    variantId: number;
    listingId: number | null;
    qtyOrdered: number;
    unitPrice: string;
    lineDiscount: string;
    notes: string | null;
  }[]
> {
  const resolved: Awaited<ReturnType<typeof resolveLines>> = [];

  for (const line of lines) {
    const variant = await catalogRepo.findVariantById(line.variantId, tx);
    if (!variant) throw new NotFoundError('Variant', line.variantId);
    if (variant.isArchived) {
      throw new ValidationError('Cannot sell an archived variant', {
        variantId: line.variantId,
      });
    }

    let unitPrice = line.unitPrice;
    let listingId = line.listingId ?? null;

    if (unitPrice === undefined || listingId === null) {
      const listing = await repo.findActiveListing(line.variantId, platformId, tx);
      if (unitPrice === undefined) {
        if (!listing) {
          throw new ValidationError(
            'This variant is not listed on that platform — supply a unitPrice',
            { variantId: line.variantId, platformId },
          );
        }
        unitPrice = listing.price;
      }
      listingId ??= listing?.id ?? null;
    }

    if (new Decimal(unitPrice).isNegative()) {
      throw new ValidationError('Unit price cannot be negative', {
        variantId: line.variantId,
      });
    }

    resolved.push({
      variantId: line.variantId,
      listingId,
      qtyOrdered: line.qtyOrdered,
      unitPrice: toMoneyString(unitPrice),
      lineDiscount: toMoneyString(line.lineDiscount ?? '0.0000'),
      notes: line.notes ?? null,
    });
  }

  return resolved;
}

/** orderGross is the sum of line totals after line discounts. */
function computeGross(
  lines: readonly { qtyOrdered: number; unitPrice: string; lineDiscount: string }[],
): string {
  return toMoneyString(
    lines.reduce(
      (total, line) =>
        total.plus(new Decimal(line.unitPrice).times(line.qtyOrdered)).minus(line.lineDiscount),
      new Decimal(0),
    ),
  );
}

export async function createOrder(
  input: CreateOrderBody,
  ctx: AuditContext,
): Promise<Order> {
  const id = await db
    .transaction(async (tx) => {
      const platform = await listingsRepo.findPlatformById(input.platformId, tx);
      if (!platform) throw new NotFoundError('Platform', input.platformId);
      if (platform.isArchived) throw new ValidationError('Cannot sell on an archived platform');

      const warehouse = await catalogRepo.findWarehouseById(input.warehouseId, tx);
      if (!warehouse) throw new NotFoundError('Warehouse', input.warehouseId);
      if (warehouse.isArchived) {
        throw new ValidationError('Cannot fulfil from an archived warehouse');
      }

      const lines = await resolveLines(input.platformId, input.lines, tx);

      const year = new Date().getUTCFullYear();
      const sequence = await repo.nextOrderSequence(year, tx);
      const orderNumber = `SO-${year}-${String(sequence).padStart(5, '0')}`;

      const orderId = await withAudit(
        tx,
        {
          entityType: 'order',
          action: 'create',
          entityIdFrom: (newId: number) => newId,
          afterFrom: (newId: number) => ({ id: newId, orderNumber, ...input }),
          context: ctx,
        },
        async (t) => {
          const newId = await repo.insertOrder(
            {
              orderNumber,
              platformId: input.platformId,
              warehouseId: input.warehouseId,
              externalOrderId: input.externalOrderId ?? null,
              customerName: input.customerName ?? null,
              customerEmail: input.customerEmail ?? null,
              shippingAddress: input.shippingAddress ?? null,
              shippingCountry: input.shippingCountry ?? null,
              currency: input.currency ?? platform.currency,
              orderGross: computeGross(lines),
              discounts: toMoneyString(input.discounts ?? '0.0000'),
              shippingCharged: toMoneyString(input.shippingCharged ?? '0.0000'),
              taxCharged: toMoneyString(input.taxCharged ?? '0.0000'),
              placedAt: input.placedAt ? toSqlTimestamp(input.placedAt) : nowSql(),
              createdBy: ctx.userId ?? null,
              notes: input.notes ?? null,
            },
            t,
          );

          await repo.insertOrderLines(
            lines.map((line) => ({ ...line, orderId: newId })),
            t,
          );

          return newId;
        },
      );

      // Confirming inside the same transaction means an order that cannot be
      // reserved is never created at all.
      if (input.confirm) await confirmWithinTransaction(tx, orderId, ctx);

      return orderId;
    })
    .catch((err) => {
      if (isDuplicateKey(err)) {
        throw new ConflictError('An order with that external id already exists on this platform');
      }
      throw err;
    });

  return loadOrder(id);
}

export async function updateOrder(
  id: number,
  input: UpdateOrderBody,
  ctx: AuditContext,
): Promise<Order> {
  await db
    .transaction(async (tx) => {
      const order = await repo.lockOrder(id, tx);
      if (!order) throw new NotFoundError('Order', id);

      // Once confirmed, quantities are reflected in `reserved`; editing them
      // here would desynchronise stock from the order.
      if (order.status !== 'draft') {
        throw new ValidationError('Only a draft order can be edited', { status: order.status });
      }

      const before = await loadOrder(id, tx);
      const lines =
        input.lines === undefined ? null : await resolveLines(order.platformId, input.lines, tx);

      if (input.warehouseId !== undefined) {
        const warehouse = await catalogRepo.findWarehouseById(input.warehouseId, tx);
        if (!warehouse) throw new NotFoundError('Warehouse', input.warehouseId);
        if (warehouse.isArchived) {
          throw new ValidationError('Cannot fulfil from an archived warehouse');
        }
      }

      await withAudit(
        tx,
        {
          entityType: 'order',
          action: 'update',
          entityId: id,
          before,
          after: input,
          context: ctx,
        },
        async (t) => {
          const values: Partial<typeof orders.$inferInsert> = {};
          if (input.warehouseId !== undefined) values.warehouseId = input.warehouseId;
          if (input.externalOrderId !== undefined) {
            values.externalOrderId = input.externalOrderId ?? null;
          }
          if (input.customerName !== undefined) values.customerName = input.customerName ?? null;
          if (input.customerEmail !== undefined) {
            values.customerEmail = input.customerEmail ?? null;
          }
          if (input.shippingAddress !== undefined) {
            values.shippingAddress = input.shippingAddress ?? null;
          }
          if (input.shippingCountry !== undefined) {
            values.shippingCountry = input.shippingCountry ?? null;
          }
          if (input.discounts !== undefined) values.discounts = toMoneyString(input.discounts);
          if (input.shippingCharged !== undefined) {
            values.shippingCharged = toMoneyString(input.shippingCharged);
          }
          if (input.taxCharged !== undefined) values.taxCharged = toMoneyString(input.taxCharged);
          if (input.notes !== undefined) values.notes = input.notes ?? null;

          if (lines !== null) {
            await repo.deleteOrderLines(id, t);
            await repo.insertOrderLines(
              lines.map((line) => ({ ...line, orderId: id })),
              t,
            );
            values.orderGross = computeGross(lines);
          }

          if (Object.keys(values).length > 0) await repo.updateOrder(id, values, t);
        },
      );
    })
    .catch((err) => {
      if (isDuplicateKey(err)) {
        throw new ConflictError('An order with that external id already exists on this platform');
      }
      throw err;
    });

  return loadOrder(id);
}

/* ------------------------------------------------------------ confirming */

/**
 * Confirming reserves the ordered quantity. `reserved` rises; `on_hand` does
 * NOT move — the units are still physically present, just spoken for.
 *
 *   available = on_hand - reserved
 *
 * so confirming 5 units reduces available by 5 and leaves on_hand untouched.
 * The ledger row records reserved_delta 5 with qty_delta 0.
 *
 * If any line cannot be reserved, applyMovements rejects the WHOLE batch, so a
 * partially reservable order stays unconfirmed with no stock touched.
 */
async function confirmWithinTransaction(
  tx: Parameters<typeof applyMovements>[0],
  orderId: number,
  ctx: AuditContext,
): Promise<void> {
  const order = await repo.lockOrder(orderId, tx);
  if (!order) throw new NotFoundError('Order', orderId);

  assertTransition(order.status, 'confirmed');

  const lines = await repo.listOrderLines(orderId, tx);
  if (lines.length === 0) {
    throw new ValidationError('Cannot confirm an order with no lines');
  }

  const movements: StockMovement[] = lines
    .map((line) => ({
      variantId: line.variantId,
      warehouseId: order.warehouseId,
      type: 'reservation' as const,
      reservedDelta: line.qtyOrdered - line.qtyReserved - line.qtyCancelled,
      refType: 'order_line',
      refId: String(line.id),
      reason: `Confirmed ${order.orderNumber}`,
    }))
    .filter((movement) => movement.reservedDelta > 0);

  if (movements.length === 0) {
    throw new ValidationError('Nothing left to reserve on this order');
  }

  await withAudit(
    tx,
    {
      entityType: 'order',
      action: 'execute',
      entityId: orderId,
      before: { status: order.status },
      after: { status: 'confirmed', reservedLines: movements.length },
      context: ctx,
    },
    async (t) => {
      await applyMovements(t, movements, { userId: ctx.userId });

      for (const line of lines) {
        const reserved = line.qtyOrdered - line.qtyCancelled;
        if (reserved !== line.qtyReserved) {
          await repo.updateOrderLine(line.id, { qtyReserved: reserved }, t);
        }
      }

      await repo.updateOrder(orderId, { status: 'confirmed', confirmedAt: nowSql() }, t);
    },
  );
}

export async function confirmOrder(id: number, ctx: AuditContext): Promise<Order> {
  await db.transaction(async (tx) => confirmWithinTransaction(tx, id, ctx));
  return loadOrder(id);
}

/* ------------------------------------------------------------- cancelling */

/**
 * Cancelling before dispatch releases the reservation — `reserved` falls,
 * `on_hand` is untouched, and the ledger records a `release`.
 *
 * Already-dispatched quantities are NOT reversed here: those units have left
 * the building and come back only through a return (phase 7).
 */
export async function cancelOrder(
  id: number,
  reason: string,
  ctx: AuditContext,
): Promise<Order> {
  await db.transaction(async (tx) => {
    const order = await repo.lockOrder(id, tx);
    if (!order) throw new NotFoundError('Order', id);

    assertTransition(order.status, 'cancelled');

    const lines = await repo.listOrderLines(id, tx);

    const toCancel = lines
      .map((line) => ({
        line,
        // Everything not yet shipped or already cancelled.
        qty: line.qtyOrdered - line.qtyDispatched - line.qtyCancelled,
      }))
      .filter((entry) => entry.qty > 0);

    const movements: StockMovement[] = toCancel
      .filter((entry) => entry.line.qtyReserved > 0)
      .map((entry) => ({
        variantId: entry.line.variantId,
        warehouseId: order.warehouseId,
        type: 'release' as const,
        reservedDelta: -Math.min(entry.qty, entry.line.qtyReserved),
        refType: 'order_line',
        refId: String(entry.line.id),
        reason: `Cancelled ${order.orderNumber}: ${reason}`,
      }));

    await withAudit(
      tx,
      {
        entityType: 'order',
        action: 'execute',
        entityId: id,
        before: { status: order.status },
        after: { status: 'cancelled', reason, releasedLines: movements.length },
        context: ctx,
      },
      async (t) => {
        if (movements.length > 0) await applyMovements(t, movements, { userId: ctx.userId });

        for (const entry of toCancel) {
          await repo.updateOrderLine(
            entry.line.id,
            {
              qtyCancelled: entry.line.qtyCancelled + entry.qty,
              qtyReserved: Math.max(0, entry.line.qtyReserved - entry.qty),
            },
            t,
          );
        }

        await repo.updateOrder(
          id,
          { status: 'cancelled', cancelledAt: nowSql(), cancelReason: reason },
          t,
        );
      },
    );
  });

  return loadOrder(id);
}

/* --------------------------------------------------------------- querying */

export async function listOrders(query: OrderQuery): Promise<Paginated<OrderListItem>> {
  const { ids, total } = await repo.listOrders({
    status: query.status,
    platformId: query.platformId,
    warehouseId: query.warehouseId,
    search: query.search,
    from: query.from,
    to: query.to,
    page: query.page,
    pageSize: query.pageSize,
    order: query.order,
  });

  const data = await Promise.all(
    ids.map(async (id) => {
      const { lines: _lines, ...rest } = await loadOrder(id);
      return rest;
    }),
  );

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

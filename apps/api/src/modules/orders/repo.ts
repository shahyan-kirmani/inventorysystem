import { and, asc, count, desc, eq, gte, like, lte, or } from 'drizzle-orm';
import { db, type DbOrTx } from '../../db/client';
import {
  listings,
  orderLines,
  orders,
  platforms,
  productVariants,
  products,
  warehouses,
} from '../../db/schema/index';
import { combine } from '../catalog/repo';

/** Queries only. No business rules, and nothing here writes to stock tables. */

export async function findOrderById(id: number, tx: DbOrTx = db) {
  const rows = await tx
    .select({
      order: orders,
      platformCode: platforms.code,
      platformName: platforms.name,
      warehouseCode: warehouses.code,
    })
    .from(orders)
    .innerJoin(platforms, eq(platforms.id, orders.platformId))
    .innerJoin(warehouses, eq(warehouses.id, orders.warehouseId))
    .where(eq(orders.id, id))
    .limit(1);
  return rows[0] ?? null;
}

/**
 * Locks the order header. Every status change takes this first, so two
 * concurrent confirms or dispatches serialise instead of both reading the same
 * line quantities.
 */
export async function lockOrder(id: number, tx: DbOrTx) {
  const rows = await tx.select().from(orders).where(eq(orders.id, id)).for('update').limit(1);
  return rows[0] ?? null;
}

export async function listOrderLines(orderId: number, tx: DbOrTx = db) {
  return tx
    .select({
      id: orderLines.id,
      variantId: orderLines.variantId,
      sku: productVariants.sku,
      productName: products.name,
      listingId: orderLines.listingId,
      qtyOrdered: orderLines.qtyOrdered,
      qtyReserved: orderLines.qtyReserved,
      qtyDispatched: orderLines.qtyDispatched,
      qtyCancelled: orderLines.qtyCancelled,
      qtyReturned: orderLines.qtyReturned,
      unitPrice: orderLines.unitPrice,
      lineDiscount: orderLines.lineDiscount,
      cogsUnit: orderLines.cogsUnit,
      notes: orderLines.notes,
    })
    .from(orderLines)
    .innerJoin(productVariants, eq(productVariants.id, orderLines.variantId))
    .innerJoin(products, eq(products.id, productVariants.productId))
    .where(eq(orderLines.orderId, orderId))
    .orderBy(asc(orderLines.id));
}

export async function findOrderLineById(id: number, tx: DbOrTx = db) {
  const rows = await tx.select().from(orderLines).where(eq(orderLines.id, id)).limit(1);
  return rows[0] ?? null;
}

export async function insertOrder(
  values: typeof orders.$inferInsert,
  tx: DbOrTx = db,
): Promise<number> {
  const [res] = await tx.insert(orders).values(values);
  return res.insertId;
}

export async function updateOrder(
  id: number,
  values: Partial<typeof orders.$inferInsert>,
  tx: DbOrTx = db,
) {
  await tx.update(orders).set(values).where(eq(orders.id, id));
}

export async function insertOrderLines(
  rows: (typeof orderLines.$inferInsert)[],
  tx: DbOrTx = db,
) {
  if (rows.length === 0) return;
  await tx.insert(orderLines).values(rows);
}

export async function updateOrderLine(
  id: number,
  values: Partial<typeof orderLines.$inferInsert>,
  tx: DbOrTx = db,
) {
  await tx.update(orderLines).set(values).where(eq(orderLines.id, id));
}

/** Draft lines are working data; a draft order has never moved stock. */
export async function deleteOrderLines(orderId: number, tx: DbOrTx = db) {
  await tx.delete(orderLines).where(eq(orderLines.orderId, orderId));
}

/** The price this variant sells at on the order's platform, if it is listed. */
export async function findActiveListing(
  variantId: number,
  platformId: number,
  tx: DbOrTx = db,
) {
  const rows = await tx
    .select()
    .from(listings)
    .where(and(eq(listings.variantId, variantId), eq(listings.platformId, platformId)))
    // An active listing is the real price; a paused or draft one is a fallback.
    .orderBy(
      desc(eq(listings.status, 'active')),
      desc(listings.id),
    )
    .limit(1);
  return rows[0] ?? null;
}

export async function nextOrderSequence(year: number, tx: DbOrTx = db): Promise<number> {
  const rows = await tx
    .select({ value: count() })
    .from(orders)
    .where(like(orders.orderNumber, `SO-${year}-%`));
  return (rows[0]?.value ?? 0) + 1;
}

function toSqlTimestamp(iso: string): string {
  return new Date(iso).toISOString().slice(0, 23).replace('T', ' ');
}

export interface OrderFilters {
  status?: string;
  platformId?: number;
  warehouseId?: number;
  search?: string;
  from?: string;
  to?: string;
  page: number;
  pageSize: number;
  order: 'asc' | 'desc';
}

export async function listOrders(filters: OrderFilters, tx: DbOrTx = db) {
  const where = combine([
    filters.status ? eq(orders.status, filters.status as 'draft') : undefined,
    filters.platformId ? eq(orders.platformId, filters.platformId) : undefined,
    filters.warehouseId ? eq(orders.warehouseId, filters.warehouseId) : undefined,
    filters.from ? gte(orders.placedAt, toSqlTimestamp(filters.from)) : undefined,
    filters.to ? lte(orders.placedAt, toSqlTimestamp(filters.to)) : undefined,
    filters.search
      ? or(
          like(orders.orderNumber, `%${filters.search}%`),
          like(orders.externalOrderId, `%${filters.search}%`),
          like(orders.customerName, `%${filters.search}%`),
          like(orders.customerEmail, `%${filters.search}%`),
        )
      : undefined,
  ]);

  const direction = filters.order === 'asc' ? asc : desc;

  const rows = await tx
    .select({ id: orders.id })
    .from(orders)
    .where(where)
    .orderBy(direction(orders.id))
    .limit(filters.pageSize)
    .offset((filters.page - 1) * filters.pageSize);

  const totals = await tx.select({ value: count() }).from(orders).where(where);

  return { ids: rows.map((r) => r.id), total: totals[0]?.value ?? 0 };
}

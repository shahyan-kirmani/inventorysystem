import { and, asc, count, desc, eq, gt, gte, inArray, lte, ne, or, like, sql, type SQL } from 'drizzle-orm';
import { db, type DbOrTx } from '../../db/client';
import {
  productVariants,
  products,
  stockItems,
  stockLedger,
  stockReservations,
  users,
  warehouses,
} from '../../db/schema/index';
import { combine } from '../catalog/repo';

/** Queries only. No business rules, and nothing here writes to stock tables. */

export async function findStockItem(
  variantId: number,
  warehouseId: number,
  tx: DbOrTx = db,
) {
  const rows = await tx
    .select()
    .from(stockItems)
    .where(and(eq(stockItems.variantId, variantId), eq(stockItems.warehouseId, warehouseId)))
    .limit(1);
  return rows[0] ?? null;
}

export async function listStockForVariant(variantId: number, tx: DbOrTx = db) {
  return tx
    .select()
    .from(stockItems)
    .where(eq(stockItems.variantId, variantId))
    .orderBy(asc(stockItems.warehouseId));
}

export interface StockLevelFilters {
  variantId?: number;
  productId?: number;
  warehouseId?: number;
  search?: string;
  onlyInStock: boolean;
  includeArchived: boolean;
  page: number;
  pageSize: number;
  sort?: string;
  order: 'asc' | 'desc';
}

const STOCK_SORT_COLUMNS = {
  sku: productVariants.sku,
  onHand: stockItems.onHand,
  reserved: stockItems.reserved,
  available: sql`${stockItems.onHand} - ${stockItems.reserved}`,
  updatedAt: stockItems.updatedAt,
} as const;

export async function listStockLevels(filters: StockLevelFilters, tx: DbOrTx = db) {
  const where = combine([
    filters.variantId ? eq(stockItems.variantId, filters.variantId) : undefined,
    filters.productId ? eq(productVariants.productId, filters.productId) : undefined,
    filters.warehouseId ? eq(stockItems.warehouseId, filters.warehouseId) : undefined,
    filters.includeArchived ? undefined : eq(productVariants.isArchived, false),
    filters.onlyInStock
      ? or(
          gt(stockItems.onHand, 0),
          gt(stockItems.reserved, 0),
          gt(stockItems.inTransit, 0),
        )
      : undefined,
    filters.search
      ? or(
          like(productVariants.sku, `%${filters.search}%`),
          like(products.name, `%${filters.search}%`),
        )
      : undefined,
  ]);

  const sortColumn =
    STOCK_SORT_COLUMNS[filters.sort as keyof typeof STOCK_SORT_COLUMNS] ?? stockItems.id;
  const direction = filters.order === 'asc' ? asc : desc;

  const rows = await tx
    .select({
      id: stockItems.id,
      variantId: stockItems.variantId,
      warehouseId: stockItems.warehouseId,
      onHand: stockItems.onHand,
      reserved: stockItems.reserved,
      inTransit: stockItems.inTransit,
      avgUnitCost: stockItems.avgUnitCost,
      updatedAt: stockItems.updatedAt,
      sku: productVariants.sku,
      variantName: productVariants.name,
      isArchived: productVariants.isArchived,
      productId: products.id,
      productName: products.name,
      warehouseCode: warehouses.code,
      warehouseName: warehouses.name,
    })
    .from(stockItems)
    .innerJoin(productVariants, eq(productVariants.id, stockItems.variantId))
    .innerJoin(products, eq(products.id, productVariants.productId))
    .innerJoin(warehouses, eq(warehouses.id, stockItems.warehouseId))
    .where(where)
    .orderBy(direction(sortColumn))
    .limit(filters.pageSize)
    .offset((filters.page - 1) * filters.pageSize);

  const totals = await tx
    .select({ value: count() })
    .from(stockItems)
    .innerJoin(productVariants, eq(productVariants.id, stockItems.variantId))
    .innerJoin(products, eq(products.id, productVariants.productId))
    .innerJoin(warehouses, eq(warehouses.id, stockItems.warehouseId))
    .where(where);

  return { rows, total: totals[0]?.value ?? 0 };
}

/* ----------------------------------------------------------------- ledger */

export interface LedgerFilters {
  variantId?: number;
  productId?: number;
  warehouseId?: number;
  movementType?: string;
  refType?: string;
  refId?: string;
  correlationId?: string;
  userId?: number;
  from?: string;
  to?: string;
  page: number;
  pageSize: number;
  order: 'asc' | 'desc';
}

function toSqlTimestamp(iso: string): string {
  return new Date(iso).toISOString().slice(0, 23).replace('T', ' ');
}

export async function listLedger(filters: LedgerFilters, tx: DbOrTx = db) {
  const where = combine([
    filters.variantId ? eq(stockLedger.variantId, filters.variantId) : undefined,
    filters.productId ? eq(productVariants.productId, filters.productId) : undefined,
    filters.warehouseId ? eq(stockLedger.warehouseId, filters.warehouseId) : undefined,
    filters.movementType
      ? eq(stockLedger.movementType, filters.movementType as 'receipt')
      : undefined,
    filters.refType ? eq(stockLedger.refType, filters.refType) : undefined,
    filters.refId ? eq(stockLedger.refId, filters.refId) : undefined,
    filters.correlationId ? eq(stockLedger.correlationId, filters.correlationId) : undefined,
    filters.userId ? eq(stockLedger.userId, filters.userId) : undefined,
    filters.from ? gte(stockLedger.createdAt, toSqlTimestamp(filters.from)) : undefined,
    filters.to ? lte(stockLedger.createdAt, toSqlTimestamp(filters.to)) : undefined,
  ]);

  // Ordering by id, not created_at: two movements in the same millisecond must
  // still read back in the order they were written.
  const direction = filters.order === 'asc' ? asc : desc;

  const rows = await tx
    .select({
      id: stockLedger.id,
      variantId: stockLedger.variantId,
      warehouseId: stockLedger.warehouseId,
      movementType: stockLedger.movementType,
      qtyDelta: stockLedger.qtyDelta,
      reservedDelta: stockLedger.reservedDelta,
      inTransitDelta: stockLedger.inTransitDelta,
      onHandAfter: stockLedger.onHandAfter,
      reservedAfter: stockLedger.reservedAfter,
      inTransitAfter: stockLedger.inTransitAfter,
      unitCost: stockLedger.unitCost,
      avgUnitCostAfter: stockLedger.avgUnitCostAfter,
      refType: stockLedger.refType,
      refId: stockLedger.refId,
      reason: stockLedger.reason,
      correlationId: stockLedger.correlationId,
      userId: stockLedger.userId,
      createdAt: stockLedger.createdAt,
      sku: productVariants.sku,
      productName: products.name,
      warehouseCode: warehouses.code,
      userName: users.name,
    })
    .from(stockLedger)
    .innerJoin(productVariants, eq(productVariants.id, stockLedger.variantId))
    .innerJoin(products, eq(products.id, productVariants.productId))
    .innerJoin(warehouses, eq(warehouses.id, stockLedger.warehouseId))
    .leftJoin(users, eq(users.id, stockLedger.userId))
    .where(where)
    .orderBy(direction(stockLedger.id))
    .limit(filters.pageSize)
    .offset((filters.page - 1) * filters.pageSize);

  const totals = await tx
    .select({ value: count() })
    .from(stockLedger)
    .innerJoin(productVariants, eq(productVariants.id, stockLedger.variantId))
    .where(where);

  return { rows, total: totals[0]?.value ?? 0 };
}

/**
 * Re-sums the ledger for one (variant, warehouse). The result must equal
 * stock_items — the nightly reconciliation job in phase 11 uses this, and the
 * Phase 2 acceptance test asserts it directly.
 */
export async function sumLedger(
  variantId: number,
  warehouseId: number,
  tx: DbOrTx = db,
): Promise<{ qty: number; reserved: number; inTransit: number }> {
  const rows = await tx
    .select({
      qty: sql<string>`coalesce(sum(${stockLedger.qtyDelta}), 0)`,
      reserved: sql<string>`coalesce(sum(${stockLedger.reservedDelta}), 0)`,
      inTransit: sql<string>`coalesce(sum(${stockLedger.inTransitDelta}), 0)`,
    })
    .from(stockLedger)
    .where(
      and(eq(stockLedger.variantId, variantId), eq(stockLedger.warehouseId, warehouseId)),
    );

  const row = rows[0];
  return {
    qty: Number(row?.qty ?? 0),
    reserved: Number(row?.reserved ?? 0),
    inTransit: Number(row?.inTransit ?? 0),
  };
}

/**
 * Every (variant, warehouse) whose ledger sum disagrees with stock_items.
 *
 * SUM() over an INT column yields DECIMAL, which mysql2 returns as a string
 * (decimalNumbers is off so money never becomes a JS number). Quantities are
 * INT, so the sums are cast back to SIGNED in SQL and coerced in JS — otherwise
 * callers get "10" where they expect 10.
 */
export async function findLedgerDrift(tx: DbOrTx = db) {
  const result = await tx.execute(sql`
    select si.variant_id   as variantId,
           si.warehouse_id as warehouseId,
           si.on_hand      as onHand,
           si.reserved     as reserved,
           si.in_transit   as inTransit,
           cast(coalesce(l.qty, 0)        as signed) as ledgerQty,
           cast(coalesce(l.reserved, 0)   as signed) as ledgerReserved,
           cast(coalesce(l.in_transit, 0) as signed) as ledgerInTransit
      from stock_items si
      left join (
        select variant_id, warehouse_id,
               sum(qty_delta)        as qty,
               sum(reserved_delta)   as reserved,
               sum(in_transit_delta) as in_transit
          from stock_ledger
         group by variant_id, warehouse_id
      ) l on l.variant_id = si.variant_id and l.warehouse_id = si.warehouse_id
     where si.on_hand    <> coalesce(l.qty, 0)
        or si.reserved   <> coalesce(l.reserved, 0)
        or si.in_transit <> coalesce(l.in_transit, 0)
  `);

  const rows = result[0] as unknown as Record<string, unknown>[];

  return rows.map((row) => ({
    variantId: Number(row.variantId),
    warehouseId: Number(row.warehouseId),
    onHand: Number(row.onHand),
    reserved: Number(row.reserved),
    inTransit: Number(row.inTransit),
    ledgerQty: Number(row.ledgerQty),
    ledgerReserved: Number(row.ledgerReserved),
    ledgerInTransit: Number(row.ledgerInTransit),
  }));
}

/* ----------------------------------------------------------- reservations */

export async function insertReservation(
  values: typeof stockReservations.$inferInsert,
  tx: DbOrTx = db,
): Promise<number> {
  const [res] = await tx.insert(stockReservations).values(values);
  return res.insertId;
}

export async function findReservationById(id: number, tx: DbOrTx = db) {
  const rows = await tx
    .select()
    .from(stockReservations)
    .where(eq(stockReservations.id, id))
    .limit(1);
  return rows[0] ?? null;
}

/** Locks the reservation so two releases cannot both take the same quantity. */
export async function lockReservation(id: number, tx: DbOrTx) {
  const rows = await tx
    .select()
    .from(stockReservations)
    .where(eq(stockReservations.id, id))
    .for('update')
    .limit(1);
  return rows[0] ?? null;
}

export async function listReservationsByRef(
  refType: string,
  refId: string,
  tx: DbOrTx = db,
) {
  return tx
    .select()
    .from(stockReservations)
    .where(and(eq(stockReservations.refType, refType), eq(stockReservations.refId, refId)))
    .orderBy(asc(stockReservations.id));
}

export async function listOpenReservations(
  variantId: number,
  warehouseId: number,
  tx: DbOrTx = db,
) {
  return tx
    .select()
    .from(stockReservations)
    .where(
      and(
        eq(stockReservations.variantId, variantId),
        eq(stockReservations.warehouseId, warehouseId),
        ne(stockReservations.status, 'released'),
        ne(stockReservations.status, 'consumed'),
      ),
    )
    .orderBy(asc(stockReservations.id));
}

export async function updateReservation(
  id: number,
  values: Partial<typeof stockReservations.$inferInsert>,
  tx: DbOrTx = db,
) {
  await tx.update(stockReservations).set(values).where(eq(stockReservations.id, id));
}

/**
 * Stock rows for a page of variants in one warehouse, in a single query.
 *
 * Variants with no row in this warehouse are simply absent — the caller treats
 * a missing row as zero rather than this inventing one, because creating a
 * stock_items row is applyMovements()' job, not a read's.
 */
export async function listStockForVariants(
  variantIds: readonly number[],
  warehouseId: number,
  tx: DbOrTx = db,
) {
  if (variantIds.length === 0) return [];
  return tx
    .select({
      variantId: stockItems.variantId,
      onHand: stockItems.onHand,
      reserved: stockItems.reserved,
      inTransit: stockItems.inTransit,
    })
    .from(stockItems)
    .where(
      and(
        inArray(stockItems.variantId, [...variantIds]),
        eq(stockItems.warehouseId, warehouseId),
      ),
    );
}

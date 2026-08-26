import { and, asc, count, desc, eq, like, or, sql } from 'drizzle-orm';
import { db, type DbOrTx } from '../../db/client';
import {
  goodsReceiptLines,
  goodsReceipts,
  poLines,
  productVariants,
  products,
  purchaseOrders,
  supplierVariants,
  suppliers,
  users,
  warehouses,
} from '../../db/schema/index';
import { combine } from '../catalog/repo';

/** Queries only. No business rules, and nothing here writes to stock tables. */

/* ------------------------------------------------------- supplier variants */

export async function listSupplierVariants(
  filters: { supplierId?: number; variantId?: number; includeArchived: boolean },
  tx: DbOrTx = db,
) {
  return tx
    .select({
      id: supplierVariants.id,
      supplierId: supplierVariants.supplierId,
      supplierName: suppliers.name,
      variantId: supplierVariants.variantId,
      sku: productVariants.sku,
      productName: products.name,
      supplierSku: supplierVariants.supplierSku,
      url: supplierVariants.url,
      unitPrice: supplierVariants.unitPrice,
      currency: supplierVariants.currency,
      moq: supplierVariants.moq,
      leadTimeDays: supplierVariants.leadTimeDays,
      isPreferred: supplierVariants.isPreferred,
      isArchived: supplierVariants.isArchived,
      notes: supplierVariants.notes,
    })
    .from(supplierVariants)
    .innerJoin(suppliers, eq(suppliers.id, supplierVariants.supplierId))
    .innerJoin(productVariants, eq(productVariants.id, supplierVariants.variantId))
    .innerJoin(products, eq(products.id, productVariants.productId))
    .where(
      combine([
        filters.supplierId ? eq(supplierVariants.supplierId, filters.supplierId) : undefined,
        filters.variantId ? eq(supplierVariants.variantId, filters.variantId) : undefined,
        filters.includeArchived ? undefined : eq(supplierVariants.isArchived, false),
      ]),
    )
    .orderBy(desc(supplierVariants.isPreferred), asc(productVariants.sku));
}

export async function findSupplierVariant(
  supplierId: number,
  variantId: number,
  tx: DbOrTx = db,
) {
  const rows = await tx
    .select()
    .from(supplierVariants)
    .where(
      and(
        eq(supplierVariants.supplierId, supplierId),
        eq(supplierVariants.variantId, variantId),
      ),
    )
    .limit(1);
  return rows[0] ?? null;
}

export async function findSupplierVariantById(id: number, tx: DbOrTx = db) {
  const rows = await tx
    .select()
    .from(supplierVariants)
    .where(eq(supplierVariants.id, id))
    .limit(1);
  return rows[0] ?? null;
}

export async function insertSupplierVariant(
  values: typeof supplierVariants.$inferInsert,
  tx: DbOrTx = db,
): Promise<number> {
  const [res] = await tx.insert(supplierVariants).values(values);
  return res.insertId;
}

export async function updateSupplierVariant(
  id: number,
  values: Partial<typeof supplierVariants.$inferInsert>,
  tx: DbOrTx = db,
) {
  await tx.update(supplierVariants).set(values).where(eq(supplierVariants.id, id));
}

/** Only one supplier per variant may be preferred. */
export async function clearPreferredSupplier(
  variantId: number,
  exceptId: number | null,
  tx: DbOrTx = db,
) {
  await tx
    .update(supplierVariants)
    .set({ isPreferred: false })
    .where(
      combine([
        eq(supplierVariants.variantId, variantId),
        eq(supplierVariants.isPreferred, true),
        exceptId === null ? undefined : sql`${supplierVariants.id} <> ${exceptId}`,
      ]),
    );
}

/* --------------------------------------------------------- purchase orders */

export async function findPurchaseOrderById(id: number, tx: DbOrTx = db) {
  const rows = await tx
    .select({
      po: purchaseOrders,
      supplierName: suppliers.name,
      warehouseCode: warehouses.code,
    })
    .from(purchaseOrders)
    .innerJoin(suppliers, eq(suppliers.id, purchaseOrders.supplierId))
    .innerJoin(warehouses, eq(warehouses.id, purchaseOrders.warehouseId))
    .where(eq(purchaseOrders.id, id))
    .limit(1);
  return rows[0] ?? null;
}

/**
 * Locks the PO header for the duration of a status change. Receiving two
 * deliveries against one PO concurrently must serialise here, or both could
 * read the same line quantities and over-receive.
 */
export async function lockPurchaseOrder(id: number, tx: DbOrTx) {
  const rows = await tx
    .select()
    .from(purchaseOrders)
    .where(eq(purchaseOrders.id, id))
    .for('update')
    .limit(1);
  return rows[0] ?? null;
}

export async function listPoLines(purchaseOrderId: number, tx: DbOrTx = db) {
  return tx
    .select({
      id: poLines.id,
      variantId: poLines.variantId,
      sku: productVariants.sku,
      productName: products.name,
      qtyOrdered: poLines.qtyOrdered,
      qtyReceived: poLines.qtyReceived,
      qtyCancelled: poLines.qtyCancelled,
      unitPrice: poLines.unitPrice,
      notes: poLines.notes,
    })
    .from(poLines)
    .innerJoin(productVariants, eq(productVariants.id, poLines.variantId))
    .innerJoin(products, eq(products.id, productVariants.productId))
    .where(eq(poLines.purchaseOrderId, purchaseOrderId))
    .orderBy(asc(poLines.id));
}

export async function findPoLineById(id: number, tx: DbOrTx = db) {
  const rows = await tx.select().from(poLines).where(eq(poLines.id, id)).limit(1);
  return rows[0] ?? null;
}

export async function insertPurchaseOrder(
  values: typeof purchaseOrders.$inferInsert,
  tx: DbOrTx = db,
): Promise<number> {
  const [res] = await tx.insert(purchaseOrders).values(values);
  return res.insertId;
}

export async function updatePurchaseOrder(
  id: number,
  values: Partial<typeof purchaseOrders.$inferInsert>,
  tx: DbOrTx = db,
) {
  await tx.update(purchaseOrders).set(values).where(eq(purchaseOrders.id, id));
}

export async function insertPoLines(
  rows: (typeof poLines.$inferInsert)[],
  tx: DbOrTx = db,
) {
  if (rows.length === 0) return;
  await tx.insert(poLines).values(rows);
}

export async function updatePoLine(
  id: number,
  values: Partial<typeof poLines.$inferInsert>,
  tx: DbOrTx = db,
) {
  await tx.update(poLines).set(values).where(eq(poLines.id, id));
}

/** Draft lines are working data; a draft PO has never moved stock. */
export async function deletePoLines(purchaseOrderId: number, tx: DbOrTx = db) {
  await tx.delete(poLines).where(eq(poLines.purchaseOrderId, purchaseOrderId));
}

export async function listPurchaseOrders(
  filters: {
    status?: string;
    supplierId?: number;
    warehouseId?: number;
    search?: string;
    page: number;
    pageSize: number;
    order: 'asc' | 'desc';
  },
  tx: DbOrTx = db,
) {
  const where = combine([
    filters.status ? eq(purchaseOrders.status, filters.status as 'draft') : undefined,
    filters.supplierId ? eq(purchaseOrders.supplierId, filters.supplierId) : undefined,
    filters.warehouseId ? eq(purchaseOrders.warehouseId, filters.warehouseId) : undefined,
    filters.search
      ? or(
          like(purchaseOrders.poNumber, `%${filters.search}%`),
          like(purchaseOrders.reference, `%${filters.search}%`),
          like(suppliers.name, `%${filters.search}%`),
        )
      : undefined,
  ]);

  const direction = filters.order === 'asc' ? asc : desc;

  const rows = await tx
    .select({
      po: purchaseOrders,
      supplierName: suppliers.name,
      warehouseCode: warehouses.code,
    })
    .from(purchaseOrders)
    .innerJoin(suppliers, eq(suppliers.id, purchaseOrders.supplierId))
    .innerJoin(warehouses, eq(warehouses.id, purchaseOrders.warehouseId))
    .where(where)
    .orderBy(direction(purchaseOrders.id))
    .limit(filters.pageSize)
    .offset((filters.page - 1) * filters.pageSize);

  const totals = await tx
    .select({ value: count() })
    .from(purchaseOrders)
    .innerJoin(suppliers, eq(suppliers.id, purchaseOrders.supplierId))
    .where(where);

  return { rows, total: totals[0]?.value ?? 0 };
}

/** The next sequence number for a PO in the given year. */
export async function nextPoSequence(year: number, tx: DbOrTx = db): Promise<number> {
  const rows = await tx
    .select({ value: count() })
    .from(purchaseOrders)
    .where(like(purchaseOrders.poNumber, `PO-${year}-%`));
  return (rows[0]?.value ?? 0) + 1;
}

export async function nextReceiptSequence(year: number, tx: DbOrTx = db): Promise<number> {
  const rows = await tx
    .select({ value: count() })
    .from(goodsReceipts)
    .where(like(goodsReceipts.receiptNumber, `GR-${year}-%`));
  return (rows[0]?.value ?? 0) + 1;
}

/* ---------------------------------------------------------- goods receipts */

export async function insertGoodsReceipt(
  values: typeof goodsReceipts.$inferInsert,
  tx: DbOrTx = db,
): Promise<number> {
  const [res] = await tx.insert(goodsReceipts).values(values);
  return res.insertId;
}

export async function insertGoodsReceiptLines(
  rows: (typeof goodsReceiptLines.$inferInsert)[],
  tx: DbOrTx = db,
) {
  if (rows.length === 0) return;
  await tx.insert(goodsReceiptLines).values(rows);
}

export async function findGoodsReceiptById(id: number, tx: DbOrTx = db) {
  const rows = await tx
    .select({
      receipt: goodsReceipts,
      poNumber: purchaseOrders.poNumber,
      warehouseCode: warehouses.code,
      receivedByName: users.name,
    })
    .from(goodsReceipts)
    .leftJoin(purchaseOrders, eq(purchaseOrders.id, goodsReceipts.purchaseOrderId))
    .innerJoin(warehouses, eq(warehouses.id, goodsReceipts.warehouseId))
    .leftJoin(users, eq(users.id, goodsReceipts.receivedBy))
    .where(eq(goodsReceipts.id, id))
    .limit(1);
  return rows[0] ?? null;
}

export async function listGoodsReceiptLines(goodsReceiptId: number, tx: DbOrTx = db) {
  return tx
    .select({
      id: goodsReceiptLines.id,
      poLineId: goodsReceiptLines.poLineId,
      variantId: goodsReceiptLines.variantId,
      sku: productVariants.sku,
      qty: goodsReceiptLines.qty,
      unitCost: goodsReceiptLines.unitCost,
    })
    .from(goodsReceiptLines)
    .innerJoin(productVariants, eq(productVariants.id, goodsReceiptLines.variantId))
    .where(eq(goodsReceiptLines.goodsReceiptId, goodsReceiptId))
    .orderBy(asc(goodsReceiptLines.id));
}

export async function listGoodsReceipts(
  filters: {
    purchaseOrderId?: number;
    warehouseId?: number;
    page: number;
    pageSize: number;
    order: 'asc' | 'desc';
  },
  tx: DbOrTx = db,
) {
  const where = combine([
    filters.purchaseOrderId
      ? eq(goodsReceipts.purchaseOrderId, filters.purchaseOrderId)
      : undefined,
    filters.warehouseId ? eq(goodsReceipts.warehouseId, filters.warehouseId) : undefined,
  ]);

  const direction = filters.order === 'asc' ? asc : desc;

  const rows = await tx
    .select({ id: goodsReceipts.id })
    .from(goodsReceipts)
    .where(where)
    .orderBy(direction(goodsReceipts.id))
    .limit(filters.pageSize)
    .offset((filters.page - 1) * filters.pageSize);

  const totals = await tx.select({ value: count() }).from(goodsReceipts).where(where);

  return { ids: rows.map((r) => r.id), total: totals[0]?.value ?? 0 };
}

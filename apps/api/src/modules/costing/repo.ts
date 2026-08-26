import { and, asc, count, desc, eq, isNull, lte, ne, or, gt, sql } from 'drizzle-orm';
import { db, type DbOrTx } from '../../db/client';
import {
  costComponentTypes,
  productVariants,
  products,
  stockItems,
  suppliers,
  variantCostLines,
  variantCosts,
  warehouses,
} from '../../db/schema/index';
import { combine } from '../catalog/repo';

/** Queries only. No business rules. */

/* --------------------------------------------------------- component types */

export async function listComponentTypes(includeInactive: boolean, tx: DbOrTx = db) {
  return tx
    .select()
    .from(costComponentTypes)
    .where(includeInactive ? undefined : eq(costComponentTypes.isActive, true))
    .orderBy(asc(costComponentTypes.sortOrder), asc(costComponentTypes.code));
}

export async function findComponentTypeById(id: number, tx: DbOrTx = db) {
  const rows = await tx
    .select()
    .from(costComponentTypes)
    .where(eq(costComponentTypes.id, id))
    .limit(1);
  return rows[0] ?? null;
}

export async function insertComponentType(
  values: typeof costComponentTypes.$inferInsert,
  tx: DbOrTx = db,
): Promise<number> {
  const [res] = await tx.insert(costComponentTypes).values(values);
  return res.insertId;
}

export async function updateComponentType(
  id: number,
  values: Partial<typeof costComponentTypes.$inferInsert>,
  tx: DbOrTx = db,
) {
  await tx.update(costComponentTypes).set(values).where(eq(costComponentTypes.id, id));
}

export async function countLinesUsingComponentType(
  componentTypeId: number,
  tx: DbOrTx = db,
): Promise<number> {
  const rows = await tx
    .select({ value: count() })
    .from(variantCostLines)
    .where(eq(variantCostLines.componentTypeId, componentTypeId));
  return rows[0]?.value ?? 0;
}

/* ---------------------------------------------------------------- suppliers */

export async function listSuppliers(includeArchived: boolean, tx: DbOrTx = db) {
  return tx
    .select()
    .from(suppliers)
    .where(includeArchived ? undefined : eq(suppliers.isArchived, false))
    .orderBy(asc(suppliers.code));
}

export async function findSupplierById(id: number, tx: DbOrTx = db) {
  const rows = await tx.select().from(suppliers).where(eq(suppliers.id, id)).limit(1);
  return rows[0] ?? null;
}

export async function insertSupplier(
  values: typeof suppliers.$inferInsert,
  tx: DbOrTx = db,
): Promise<number> {
  const [res] = await tx.insert(suppliers).values(values);
  return res.insertId;
}

export async function updateSupplier(
  id: number,
  values: Partial<typeof suppliers.$inferInsert>,
  tx: DbOrTx = db,
) {
  await tx.update(suppliers).set(values).where(eq(suppliers.id, id));
}

/* ------------------------------------------------------------- cost records */

export async function findVariantCostById(id: number, tx: DbOrTx = db) {
  const rows = await tx
    .select({
      cost: variantCosts,
      supplierName: suppliers.name,
    })
    .from(variantCosts)
    .leftJoin(suppliers, eq(suppliers.id, variantCosts.supplierId))
    .where(eq(variantCosts.id, id))
    .limit(1);
  return rows[0] ?? null;
}

/** The component lines of a build-up, joined to their type definitions. */
export async function listCostLines(variantCostId: number, tx: DbOrTx = db) {
  return tx
    .select({
      id: variantCostLines.id,
      componentTypeId: variantCostLines.componentTypeId,
      value: variantCostLines.value,
      notes: variantCostLines.notes,
      code: costComponentTypes.code,
      name: costComponentTypes.name,
      allocation: costComponentTypes.allocation,
      sortOrder: costComponentTypes.sortOrder,
    })
    .from(variantCostLines)
    .innerJoin(
      costComponentTypes,
      eq(costComponentTypes.id, variantCostLines.componentTypeId),
    )
    .where(eq(variantCostLines.variantCostId, variantCostId))
    .orderBy(asc(costComponentTypes.sortOrder), asc(costComponentTypes.code));
}

/**
 * The build-up in force for a variant on a given date.
 *
 * Effective dating is half-open, [effective_from, effective_to). A NULL
 * effective_to means "still current".
 *
 * Supplier resolution:
 *  - a supplier IS named: prefer that supplier's build-up, else the generic
 *    (supplier_id IS NULL) fallback
 *  - no supplier named: prefer the generic build-up, else ANY supplier's, most
 *    recent first. Returning nothing here would report "no cost" for a variant
 *    that has clearly been priced — the caller learns which build-up was used
 *    from `appliedCost.supplierId`.
 *
 * Ties break on the latest effective_from, then the highest id.
 */
export async function findEffectiveCost(
  variantId: number,
  supplierId: number | null,
  asOf: string,
  tx: DbOrTx = db,
) {
  const inForce = and(
    eq(variantCosts.variantId, variantId),
    lte(variantCosts.effectiveFrom, asOf),
    or(isNull(variantCosts.effectiveTo), gt(variantCosts.effectiveTo, asOf)),
  );

  // Whichever kind of build-up is preferred sorts to 0, the other to 1.
  const preference =
    supplierId === null
      ? sql`case when ${variantCosts.supplierId} is null then 0 else 1 end`
      : sql`case when ${variantCosts.supplierId} = ${supplierId} then 0 else 1 end`;

  const rows = await tx
    .select({ cost: variantCosts, supplierName: suppliers.name })
    .from(variantCosts)
    .leftJoin(suppliers, eq(suppliers.id, variantCosts.supplierId))
    .where(
      supplierId === null
        ? inForce
        : and(
            inForce,
            or(eq(variantCosts.supplierId, supplierId), isNull(variantCosts.supplierId)),
          ),
    )
    .orderBy(preference, desc(variantCosts.effectiveFrom), desc(variantCosts.id))
    .limit(1);

  return rows[0] ?? null;
}

/**
 * Any build-up for the same (variant, supplier) whose date range overlaps
 * [from, to). Used to reject overlaps, which MySQL cannot express as a
 * constraint. `excludeId` lets an update ignore the row being edited.
 */
export async function findOverlappingCosts(
  variantId: number,
  supplierId: number | null,
  from: string,
  to: string | null,
  excludeId: number | null,
  tx: DbOrTx = db,
) {
  return tx
    .select()
    .from(variantCosts)
    .where(
      combine([
        eq(variantCosts.variantId, variantId),
        supplierId === null
          ? isNull(variantCosts.supplierId)
          : eq(variantCosts.supplierId, supplierId),
        excludeId === null ? undefined : ne(variantCosts.id, excludeId),
        // Two half-open ranges overlap when each starts before the other ends.
        to === null ? undefined : sql`${variantCosts.effectiveFrom} < ${to}`,
        or(isNull(variantCosts.effectiveTo), sql`${variantCosts.effectiveTo} > ${from}`),
      ]),
    )
    .orderBy(asc(variantCosts.effectiveFrom));
}

export async function listCostHistory(
  variantId: number,
  supplierId: number | undefined,
  page: number,
  pageSize: number,
  tx: DbOrTx = db,
) {
  const where = combine([
    eq(variantCosts.variantId, variantId),
    supplierId === undefined ? undefined : eq(variantCosts.supplierId, supplierId),
  ]);

  const rows = await tx
    .select({ cost: variantCosts, supplierName: suppliers.name })
    .from(variantCosts)
    .leftJoin(suppliers, eq(suppliers.id, variantCosts.supplierId))
    .where(where)
    .orderBy(desc(variantCosts.effectiveFrom), desc(variantCosts.id))
    .limit(pageSize)
    .offset((page - 1) * pageSize);

  const totals = await tx.select({ value: count() }).from(variantCosts).where(where);

  return { rows, total: totals[0]?.value ?? 0 };
}

export async function insertVariantCost(
  values: typeof variantCosts.$inferInsert,
  tx: DbOrTx = db,
): Promise<number> {
  const [res] = await tx.insert(variantCosts).values(values);
  return res.insertId;
}

export async function updateVariantCost(
  id: number,
  values: Partial<typeof variantCosts.$inferInsert>,
  tx: DbOrTx = db,
) {
  await tx.update(variantCosts).set(values).where(eq(variantCosts.id, id));
}

export async function insertCostLines(
  rows: (typeof variantCostLines.$inferInsert)[],
  tx: DbOrTx = db,
) {
  if (rows.length === 0) return;
  await tx.insert(variantCostLines).values(rows);
}

/**
 * Replaces the line set of a build-up. Cost lines are editable working data, not
 * an audit trail — the ledger is what is append-only, and every change here goes
 * through withAudit() with before/after.
 */
export async function deleteCostLines(variantCostId: number, tx: DbOrTx = db) {
  await tx.delete(variantCostLines).where(eq(variantCostLines.variantCostId, variantCostId));
}

/* ------------------------------------------------- moving-average comparison */

/** What stock ACTUALLY cost, per warehouse. Never conflated with landed cost. */
export async function listMovingAverage(variantId: number, tx: DbOrTx = db) {
  return tx
    .select({
      warehouseId: stockItems.warehouseId,
      warehouseCode: warehouses.code,
      onHand: stockItems.onHand,
      avgUnitCost: stockItems.avgUnitCost,
    })
    .from(stockItems)
    .innerJoin(warehouses, eq(warehouses.id, stockItems.warehouseId))
    .where(eq(stockItems.variantId, variantId))
    .orderBy(asc(warehouses.code));
}

export async function findVariantWithProduct(variantId: number, tx: DbOrTx = db) {
  const rows = await tx
    .select({
      variantId: productVariants.id,
      sku: productVariants.sku,
      isArchived: productVariants.isArchived,
      productId: products.id,
      productName: products.name,
    })
    .from(productVariants)
    .innerJoin(products, eq(products.id, productVariants.productId))
    .where(eq(productVariants.id, variantId))
    .limit(1);
  return rows[0] ?? null;
}

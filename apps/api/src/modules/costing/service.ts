import type {
  CostComponentType,
  CostHistoryQuery,
  CreateCostComponentTypeBody,
  CreateSupplierBody,
  CreateVariantCostBody,
  LandedCostBreakdown,
  LandedCostQuery,
  Paginated,
  PreviewLandedCostBody,
  Supplier,
  UpdateCostComponentTypeBody,
  UpdateSupplierBody,
  UpdateVariantCostBody,
  VariantCost,
  VariantCostingSummary,
} from '@inventory/shared';
import { db, type DbOrTx } from '../../db/client';
import type { costComponentTypes, suppliers, variantCosts } from '../../db/schema/index';
import { withAudit, type AuditContext } from '../../lib/audit';
import { ConflictError, NotFoundError, ValidationError } from '../../lib/errors';
import { Decimal, toMoneyString } from '../../lib/money';
import * as catalogRepo from '../catalog/repo';
import { calculateLandedCost, type CostComponentInput } from './landed-cost';
import * as repo from './repo';

function isDuplicateKey(err: unknown): boolean {
  return (err as { code?: string })?.code === 'ER_DUP_ENTRY';
}

function asConflict(err: unknown, message: string): never {
  if (isDuplicateKey(err)) throw new ConflictError(message);
  throw err;
}

function today(): string {
  return new Date().toISOString().slice(0, 10);
}

function nowSql(): string {
  return new Date().toISOString().slice(0, 23).replace('T', ' ');
}

/* --------------------------------------------------------- component types */

function toComponentType(row: typeof costComponentTypes.$inferSelect): CostComponentType {
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    description: row.description,
    allocation: row.allocation,
    sortOrder: row.sortOrder,
    isActive: row.isActive,
    createdAt: row.createdAt,
  };
}

export async function listComponentTypes(includeInactive: boolean): Promise<CostComponentType[]> {
  const rows = await repo.listComponentTypes(includeInactive);
  return rows.map(toComponentType);
}

export async function getComponentType(id: number): Promise<CostComponentType> {
  const row = await repo.findComponentTypeById(id);
  if (!row) throw new NotFoundError('Cost component type', id);
  return toComponentType(row);
}

/**
 * Creating a component type is the entire "add a new cost" workflow — the
 * calculator dispatches on `allocation` alone, so nothing else has to change for
 * it to appear in landed cost.
 */
export async function createComponentType(
  input: CreateCostComponentTypeBody,
  ctx: AuditContext,
): Promise<CostComponentType> {
  const id = await db
    .transaction(async (tx) =>
      withAudit(
        tx,
        {
          entityType: 'cost_component_type',
          action: 'create',
          entityIdFrom: (newId: number) => newId,
          afterFrom: (newId: number) => ({ id: newId, ...input }),
          context: ctx,
        },
        (t) => repo.insertComponentType(input, t),
      ),
    )
    .catch((err) => asConflict(err, 'That component type code is already in use'));

  return getComponentType(id);
}

export async function updateComponentType(
  id: number,
  input: UpdateCostComponentTypeBody,
  ctx: AuditContext,
): Promise<CostComponentType> {
  await db.transaction(async (tx) => {
    const before = await repo.findComponentTypeById(id, tx);
    if (!before) throw new NotFoundError('Cost component type', id);

    // Deactivating a type in use would silently drop it out of every build-up
    // that references it, changing historical landed costs.
    if (input.isActive === false) {
      const inUse = await repo.countLinesUsingComponentType(id, tx);
      if (inUse > 0) {
        throw new ValidationError(
          'This component type is used by existing cost build-ups; remove those lines first',
          { linesUsing: inUse },
        );
      }
    }

    await withAudit(
      tx,
      {
        entityType: 'cost_component_type',
        action: 'update',
        entityId: id,
        before: toComponentType(before),
        after: input,
        context: ctx,
      },
      (t) => repo.updateComponentType(id, input, t),
    );
  });

  return getComponentType(id);
}

/* ---------------------------------------------------------------- suppliers */

function toSupplier(row: typeof suppliers.$inferSelect): Supplier {
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    currency: row.currency,
    contactName: row.contactName,
    contactEmail: row.contactEmail,
    website: row.website,
    leadTimeDays: row.leadTimeDays,
    notes: row.notes,
    isArchived: row.isArchived,
    createdAt: row.createdAt,
  };
}

export async function listSuppliers(includeArchived: boolean): Promise<Supplier[]> {
  const rows = await repo.listSuppliers(includeArchived);
  return rows.map(toSupplier);
}

export async function getSupplier(id: number): Promise<Supplier> {
  const row = await repo.findSupplierById(id);
  if (!row) throw new NotFoundError('Supplier', id);
  return toSupplier(row);
}

export async function createSupplier(
  input: CreateSupplierBody,
  ctx: AuditContext,
): Promise<Supplier> {
  const id = await db
    .transaction(async (tx) =>
      withAudit(
        tx,
        {
          entityType: 'supplier',
          action: 'create',
          entityIdFrom: (newId: number) => newId,
          afterFrom: (newId: number) => ({ id: newId, ...input }),
          context: ctx,
        },
        (t) => repo.insertSupplier(input, t),
      ),
    )
    .catch((err) => asConflict(err, 'That supplier code is already in use'));

  return getSupplier(id);
}

export async function updateSupplier(
  id: number,
  input: UpdateSupplierBody,
  ctx: AuditContext,
): Promise<Supplier> {
  await db
    .transaction(async (tx) => {
      const before = await repo.findSupplierById(id, tx);
      if (!before) throw new NotFoundError('Supplier', id);

      await withAudit(
        tx,
        {
          entityType: 'supplier',
          action: 'update',
          entityId: id,
          before: toSupplier(before),
          after: input,
          context: ctx,
        },
        (t) => repo.updateSupplier(id, input, t),
      );
    })
    .catch((err) => asConflict(err, 'That supplier code is already in use'));

  return getSupplier(id);
}

export async function setSupplierArchived(
  id: number,
  isArchived: boolean,
  ctx: AuditContext,
): Promise<Supplier> {
  await db.transaction(async (tx) => {
    const before = await repo.findSupplierById(id, tx);
    if (!before) throw new NotFoundError('Supplier', id);
    if (before.isArchived === isArchived) return;

    await withAudit(
      tx,
      {
        entityType: 'supplier',
        action: isArchived ? 'archive' : 'restore',
        entityId: id,
        before: { isArchived: before.isArchived },
        after: { isArchived },
        context: ctx,
      },
      (t) => repo.updateSupplier(id, { isArchived, archivedAt: isArchived ? nowSql() : null }, t),
    );
  });

  return getSupplier(id);
}

/* ------------------------------------------------------------- cost build-up */

async function loadVariantCost(id: number, tx: DbOrTx = db): Promise<VariantCost> {
  const row = await repo.findVariantCostById(id, tx);
  if (!row) throw new NotFoundError('Cost build-up', id);

  const lines = await repo.listCostLines(id, tx);

  return {
    id: row.cost.id,
    variantId: row.cost.variantId,
    supplierId: row.cost.supplierId,
    supplierName: row.supplierName,
    supplierUnitPrice: row.cost.supplierUnitPrice,
    currency: row.cost.currency,
    defaultOrderQty: row.cost.defaultOrderQty,
    effectiveFrom: row.cost.effectiveFrom,
    effectiveTo: row.cost.effectiveTo,
    notes: row.cost.notes,
    createdAt: row.cost.createdAt,
    lines: lines.map((line) => ({
      id: line.id,
      componentTypeId: line.componentTypeId,
      code: line.code,
      name: line.name,
      allocation: line.allocation,
      value: line.value,
      sortOrder: line.sortOrder,
      notes: line.notes,
    })),
  };
}

/** Component types must exist and be active before a line can reference them. */
async function validateLines(
  lines: readonly { componentTypeId: number }[],
  tx: DbOrTx,
): Promise<void> {
  const seen = new Set<number>();

  for (const line of lines) {
    if (seen.has(line.componentTypeId)) {
      throw new ValidationError('Each component type may appear only once per build-up', {
        componentTypeId: line.componentTypeId,
      });
    }
    seen.add(line.componentTypeId);

    const type = await repo.findComponentTypeById(line.componentTypeId, tx);
    if (!type) throw new NotFoundError('Cost component type', line.componentTypeId);
    if (!type.isActive) {
      throw new ValidationError('That cost component type is inactive', {
        componentTypeId: line.componentTypeId,
        code: type.code,
      });
    }
  }
}

async function assertNoOverlap(
  variantId: number,
  supplierId: number | null,
  from: string,
  to: string | null,
  excludeId: number | null,
  tx: DbOrTx,
): Promise<void> {
  if (to !== null && to <= from) {
    throw new ValidationError('effectiveTo must be after effectiveFrom', { from, to });
  }

  const overlaps = await repo.findOverlappingCosts(variantId, supplierId, from, to, excludeId, tx);
  if (overlaps.length > 0) {
    throw new ConflictError(
      'A cost build-up already covers part of that date range for this variant and supplier',
      {
        conflictsWith: overlaps.map((o) => ({
          id: o.id,
          effectiveFrom: o.effectiveFrom,
          effectiveTo: o.effectiveTo,
        })),
      },
    );
  }
}

export async function createVariantCost(
  input: CreateVariantCostBody,
  ctx: AuditContext,
): Promise<VariantCost> {
  const id = await db.transaction(async (tx) => {
    const variant = await catalogRepo.findVariantById(input.variantId, tx);
    if (!variant) throw new NotFoundError('Variant', input.variantId);

    if (input.supplierId !== null) {
      const supplier = await repo.findSupplierById(input.supplierId, tx);
      if (!supplier) throw new NotFoundError('Supplier', input.supplierId);
      if (supplier.isArchived) {
        throw new ValidationError('Cannot price against an archived supplier');
      }
    }

    await validateLines(input.lines, tx);
    await assertNoOverlap(
      input.variantId,
      input.supplierId,
      input.effectiveFrom,
      input.effectiveTo ?? null,
      null,
      tx,
    );

    return withAudit(
      tx,
      {
        entityType: 'variant_cost',
        action: 'create',
        entityIdFrom: (newId: number) => newId,
        afterFrom: (newId: number) => ({ id: newId, ...input }),
        context: ctx,
      },
      async (t) => {
        const costId = await repo.insertVariantCost(
          {
            variantId: input.variantId,
            supplierId: input.supplierId,
            supplierUnitPrice: toMoneyString(input.supplierUnitPrice),
            currency: input.currency,
            defaultOrderQty: input.defaultOrderQty,
            effectiveFrom: input.effectiveFrom,
            effectiveTo: input.effectiveTo ?? null,
            notes: input.notes ?? null,
          },
          t,
        );

        await repo.insertCostLines(
          input.lines.map((line) => ({
            variantCostId: costId,
            componentTypeId: line.componentTypeId,
            value: toMoneyString(line.value),
            notes: line.notes ?? null,
          })),
          t,
        );

        return costId;
      },
    );
  });

  return loadVariantCost(id);
}

export async function updateVariantCost(
  id: number,
  input: UpdateVariantCostBody,
  ctx: AuditContext,
): Promise<VariantCost> {
  await db.transaction(async (tx) => {
    const existing = await repo.findVariantCostById(id, tx);
    if (!existing) throw new NotFoundError('Cost build-up', id);

    const before = await loadVariantCost(id, tx);

    if (input.lines !== undefined) await validateLines(input.lines, tx);

    const from = input.effectiveFrom ?? existing.cost.effectiveFrom;
    const to =
      input.effectiveTo === undefined ? existing.cost.effectiveTo : (input.effectiveTo ?? null);

    if (input.effectiveFrom !== undefined || input.effectiveTo !== undefined) {
      await assertNoOverlap(
        existing.cost.variantId,
        existing.cost.supplierId,
        from,
        to,
        id,
        tx,
      );
    }

    await withAudit(
      tx,
      {
        entityType: 'variant_cost',
        action: 'update',
        entityId: id,
        before,
        after: input,
        context: ctx,
      },
      async (t) => {
        const values: Partial<typeof variantCosts.$inferInsert> = {};
        if (input.supplierUnitPrice !== undefined) {
          values.supplierUnitPrice = toMoneyString(input.supplierUnitPrice);
        }
        if (input.currency !== undefined) values.currency = input.currency;
        if (input.defaultOrderQty !== undefined) values.defaultOrderQty = input.defaultOrderQty;
        if (input.effectiveFrom !== undefined) values.effectiveFrom = input.effectiveFrom;
        if (input.effectiveTo !== undefined) values.effectiveTo = input.effectiveTo ?? null;
        if (input.notes !== undefined) values.notes = input.notes ?? null;

        if (Object.keys(values).length > 0) await repo.updateVariantCost(id, values, t);

        if (input.lines !== undefined) {
          await repo.deleteCostLines(id, t);
          await repo.insertCostLines(
            input.lines.map((line) => ({
              variantCostId: id,
              componentTypeId: line.componentTypeId,
              value: toMoneyString(line.value),
              notes: line.notes ?? null,
            })),
            t,
          );
        }
      },
    );
  });

  return loadVariantCost(id);
}

export async function getVariantCost(id: number): Promise<VariantCost> {
  return loadVariantCost(id);
}

export async function listCostHistory(
  variantId: number,
  query: CostHistoryQuery,
): Promise<Paginated<VariantCost>> {
  const variant = await catalogRepo.findVariantById(variantId);
  if (!variant) throw new NotFoundError('Variant', variantId);

  const { rows, total } = await repo.listCostHistory(
    variantId,
    query.supplierId,
    query.page,
    query.pageSize,
  );

  const data = await Promise.all(rows.map((row) => loadVariantCost(row.cost.id)));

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

/* --------------------------------------------------------------- calculating */

function toComponentInputs(cost: VariantCost): CostComponentInput[] {
  return cost.lines.map((line) => ({
    componentTypeId: line.componentTypeId,
    code: line.code,
    name: line.name,
    allocation: line.allocation,
    value: line.value,
    sortOrder: line.sortOrder,
  }));
}

export async function getLandedCost(
  variantId: number,
  query: LandedCostQuery,
): Promise<{ appliedCost: VariantCost | null; landed: LandedCostBreakdown | null }> {
  const variant = await catalogRepo.findVariantById(variantId);
  if (!variant) throw new NotFoundError('Variant', variantId);

  const asOf = query.asOf ?? today();
  const match = await repo.findEffectiveCost(variantId, query.supplierId ?? null, asOf);

  if (!match) return { appliedCost: null, landed: null };

  const cost = await loadVariantCost(match.cost.id);
  const quantity = query.quantity ?? cost.defaultOrderQty;

  return {
    appliedCost: cost,
    landed: calculateLandedCost({
      supplierUnitPrice: cost.supplierUnitPrice,
      quantity,
      components: toComponentInputs(cost),
    }),
  };
}

/** Ad-hoc calculation with no variant involved — used by the build-up editor. */
export async function previewLandedCost(
  input: PreviewLandedCostBody,
): Promise<LandedCostBreakdown> {
  const components: CostComponentInput[] = [];

  for (const line of input.lines) {
    const type = await repo.findComponentTypeById(line.componentTypeId);
    if (!type) throw new NotFoundError('Cost component type', line.componentTypeId);

    components.push({
      componentTypeId: type.id,
      code: type.code,
      name: type.name,
      allocation: type.allocation,
      value: line.value,
      sortOrder: type.sortOrder,
    });
  }

  return calculateLandedCost({
    supplierUnitPrice: input.supplierUnitPrice,
    quantity: input.quantity,
    components,
  });
}

/**
 * Landed cost and moving-average cost, side by side and clearly distinguished.
 *
 * `landed` is a PLANNING number derived from the effective cost build-up.
 * `movingAverage` is what stock ACTUALLY cost, straight from stock_items, and is
 * the only figure COGS is ever snapshotted from. They are never added together
 * or substituted for one another; `comparison` simply reports the gap.
 */
export async function getVariantCostingSummary(
  variantId: number,
  query: LandedCostQuery,
): Promise<VariantCostingSummary> {
  const variant = await repo.findVariantWithProduct(variantId);
  if (!variant) throw new NotFoundError('Variant', variantId);

  const asOf = query.asOf ?? today();
  const { appliedCost, landed } = await getLandedCost(variantId, { ...query, asOf });

  const stock = await repo.listMovingAverage(variantId);

  const movingAverage = stock.map((row) => ({
    warehouseId: row.warehouseId,
    warehouseCode: row.warehouseCode,
    onHand: row.onHand,
    avgUnitCost: row.avgUnitCost,
    stockValue: toMoneyString(new Decimal(row.avgUnitCost).times(row.onHand)),
  }));

  // Weighted by units held, so a warehouse with 1000 units counts for more than
  // one holding 5. Warehouses with no stock contribute nothing.
  const totalUnits = movingAverage.reduce((sum, row) => sum + row.onHand, 0);
  const totalValue = movingAverage.reduce(
    (sum, row) => sum.plus(new Decimal(row.avgUnitCost).times(row.onHand)),
    new Decimal(0),
  );

  const weightedAverageUnitCost =
    totalUnits > 0 ? toMoneyString(totalValue.dividedBy(totalUnits)) : null;

  let comparison: VariantCostingSummary['comparison'] = null;

  if (landed && weightedAverageUnitCost !== null) {
    const landedUnit = new Decimal(landed.landedUnitCost);
    const averageUnit = new Decimal(weightedAverageUnitCost);
    const difference = landedUnit.minus(averageUnit);

    comparison = {
      landedUnitCost: landed.landedUnitCost,
      averageUnitCost: weightedAverageUnitCost,
      difference: toMoneyString(difference),
      differencePercent: averageUnit.isZero()
        ? '0.00'
        : difference.dividedBy(averageUnit).times(100).toFixed(2),
    };
  }

  return {
    variantId,
    sku: variant.sku,
    productName: variant.productName,
    asOf,
    appliedCost,
    landed,
    movingAverage,
    weightedAverageUnitCost,
    comparison,
  };
}

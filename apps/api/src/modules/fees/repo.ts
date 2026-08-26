import { and, asc, count, desc, eq, gt, inArray, isNull, lte, or, sql } from 'drizzle-orm';
import { db, type DbOrTx } from '../../db/client';
import {
  categories,
  feeRuleTiers,
  feeRules,
  feeTypes,
  orderFees,
  platforms,
  productVariants,
} from '../../db/schema/index';
import { combine } from '../catalog/repo';

/** Queries only. No business rules. */

/* --------------------------------------------------------------- fee types */

export async function listFeeTypes(includeInactive: boolean, tx: DbOrTx = db) {
  return tx
    .select()
    .from(feeTypes)
    .where(includeInactive ? undefined : eq(feeTypes.isActive, true))
    .orderBy(asc(feeTypes.sortOrder), asc(feeTypes.code));
}

export async function findFeeTypeById(id: number, tx: DbOrTx = db) {
  const rows = await tx.select().from(feeTypes).where(eq(feeTypes.id, id)).limit(1);
  return rows[0] ?? null;
}

export async function insertFeeType(
  values: typeof feeTypes.$inferInsert,
  tx: DbOrTx = db,
): Promise<number> {
  const [res] = await tx.insert(feeTypes).values(values);
  return res.insertId;
}

export async function updateFeeType(
  id: number,
  values: Partial<typeof feeTypes.$inferInsert>,
  tx: DbOrTx = db,
) {
  await tx.update(feeTypes).set(values).where(eq(feeTypes.id, id));
}

/* --------------------------------------------------------------- fee rules */

export async function findFeeRuleById(id: number, tx: DbOrTx = db) {
  const rows = await tx
    .select({
      rule: feeRules,
      feeCode: feeTypes.code,
      feeName: feeTypes.name,
      isDeduction: feeTypes.isDeduction,
      platformCode: platforms.code,
    })
    .from(feeRules)
    .innerJoin(feeTypes, eq(feeTypes.id, feeRules.feeTypeId))
    .innerJoin(platforms, eq(platforms.id, feeRules.platformId))
    .where(eq(feeRules.id, id))
    .limit(1);
  return rows[0] ?? null;
}

export async function listTiers(feeRuleId: number, tx: DbOrTx = db) {
  return tx
    .select()
    .from(feeRuleTiers)
    .where(eq(feeRuleTiers.feeRuleId, feeRuleId))
    .orderBy(asc(feeRuleTiers.minBasis));
}

export async function insertFeeRule(
  values: typeof feeRules.$inferInsert,
  tx: DbOrTx = db,
): Promise<number> {
  const [res] = await tx.insert(feeRules).values(values);
  return res.insertId;
}

export async function updateFeeRule(
  id: number,
  values: Partial<typeof feeRules.$inferInsert>,
  tx: DbOrTx = db,
) {
  await tx.update(feeRules).set(values).where(eq(feeRules.id, id));
}

export async function insertTiers(
  rows: (typeof feeRuleTiers.$inferInsert)[],
  tx: DbOrTx = db,
) {
  if (rows.length === 0) return;
  await tx.insert(feeRuleTiers).values(rows);
}

export async function deleteTiers(feeRuleId: number, tx: DbOrTx = db) {
  await tx.delete(feeRuleTiers).where(eq(feeRuleTiers.feeRuleId, feeRuleId));
}

export interface FeeRuleFilters {
  platformId?: number;
  feeTypeId?: number;
  scope?: string;
  asOf?: string;
  page: number;
  pageSize: number;
  order: 'asc' | 'desc';
}

export async function listFeeRules(filters: FeeRuleFilters, tx: DbOrTx = db) {
  const where = combine([
    filters.platformId ? eq(feeRules.platformId, filters.platformId) : undefined,
    filters.feeTypeId ? eq(feeRules.feeTypeId, filters.feeTypeId) : undefined,
    filters.scope ? eq(feeRules.scope, filters.scope as 'platform') : undefined,
    filters.asOf ? lte(feeRules.effectiveFrom, filters.asOf) : undefined,
    filters.asOf
      ? or(isNull(feeRules.effectiveTo), gt(feeRules.effectiveTo, filters.asOf))
      : undefined,
  ]);

  const direction = filters.order === 'asc' ? asc : desc;

  const rows = await tx
    .select({ id: feeRules.id })
    .from(feeRules)
    .where(where)
    .orderBy(asc(feeRules.priority), direction(feeRules.id))
    .limit(filters.pageSize)
    .offset((filters.page - 1) * filters.pageSize);

  const totals = await tx.select({ value: count() }).from(feeRules).where(where);

  return { ids: rows.map((r) => r.id), total: totals[0]?.value ?? 0 };
}

/**
 * Every rule that could apply to an order: right platform, in force on the date,
 * and scoped either to the whole platform or to something the order contains.
 *
 * Narrowing here rather than in the engine keeps the candidate set small; the
 * engine still decides which one wins.
 */
export async function findCandidateRules(
  platformId: number,
  asOf: string,
  scopeIds: {
    categoryIds: number[];
    productIds: number[];
    variantIds: number[];
    listingIds: number[];
  },
  tx: DbOrTx = db,
) {
  // Scope alternatives are ORed: a rule applies if it targets the whole platform
  // OR something this order actually contains.
  const alternatives = [
    eq(feeRules.scope, 'platform'),
    scopeIds.categoryIds.length > 0
      ? and(eq(feeRules.scope, 'category'), inArray(feeRules.categoryId, scopeIds.categoryIds))
      : undefined,
    scopeIds.productIds.length > 0
      ? and(eq(feeRules.scope, 'product'), inArray(feeRules.productId, scopeIds.productIds))
      : undefined,
    scopeIds.variantIds.length > 0
      ? and(eq(feeRules.scope, 'variant'), inArray(feeRules.variantId, scopeIds.variantIds))
      : undefined,
    scopeIds.listingIds.length > 0
      ? and(eq(feeRules.scope, 'listing'), inArray(feeRules.listingId, scopeIds.listingIds))
      : undefined,
  ].filter((clause): clause is NonNullable<typeof clause> => clause !== undefined);

  return tx
    .select({
      rule: feeRules,
      feeCode: feeTypes.code,
      feeName: feeTypes.name,
      isDeduction: feeTypes.isDeduction,
    })
    .from(feeRules)
    .innerJoin(feeTypes, eq(feeTypes.id, feeRules.feeTypeId))
    .where(
      and(
        eq(feeRules.platformId, platformId),
        eq(feeTypes.isActive, true),
        lte(feeRules.effectiveFrom, asOf),
        or(isNull(feeRules.effectiveTo), gt(feeRules.effectiveTo, asOf)),
        or(...alternatives),
      ),
    )
    .orderBy(asc(feeRules.priority), asc(feeRules.id));
}

/**
 * Per-variant product id and full category ancestry.
 *
 * The ancestry matters twice: a rule on a parent category must reach a product
 * filed in a child, and an `item_price` rule must charge only on the lines it
 * covers rather than on the whole order.
 */
export async function resolveVariantScopes(
  variantIds: readonly number[],
  tx: DbOrTx = db,
): Promise<Map<number, { productId: number; categoryIds: number[] }>> {
  const result = new Map<number, { productId: number; categoryIds: number[] }>();
  if (variantIds.length === 0) return result;

  const rows = await tx
    .select({
      variantId: productVariants.id,
      productId: productVariants.productId,
      categoryId: sql<number | null>`(
        select category_id from products where products.id = ${productVariants.productId}
      )`,
    })
    .from(productVariants)
    .where(inArray(productVariants.id, [...variantIds]));

  // One lookup per distinct category, reused across variants.
  const ancestryCache = new Map<number, number[]>();

  for (const row of rows) {
    const categoryIds: number[] = [];

    if (row.categoryId !== null) {
      let ancestry = ancestryCache.get(row.categoryId);
      if (!ancestry) {
        const found = await tx
          .select({ path: categories.path })
          .from(categories)
          .where(eq(categories.id, row.categoryId))
          .limit(1);
        const path = found[0]?.path ?? '/';
        ancestry = [
          row.categoryId,
          ...path.split('/').filter(Boolean).map(Number),
        ];
        ancestryCache.set(row.categoryId, ancestry);
      }
      categoryIds.push(...ancestry);
    }

    result.set(row.variantId, { productId: row.productId, categoryIds });
  }

  return result;
}

/** Category and product ids behind a set of variants, for scope matching. */
export async function resolveScopeIds(variantIds: readonly number[], tx: DbOrTx = db) {
  if (variantIds.length === 0) return { categoryIds: [], productIds: [] };

  const rows = await tx
    .select({
      productId: productVariants.productId,
      categoryId: sql<number | null>`(
        select category_id from products where products.id = ${productVariants.productId}
      )`,
    })
    .from(productVariants)
    .where(inArray(productVariants.id, [...variantIds]));

  const productIds = [...new Set(rows.map((r) => r.productId))];
  const directCategoryIds = [
    ...new Set(rows.map((r) => r.categoryId).filter((id): id is number => id !== null)),
  ];

  // A rule on a parent category applies to everything beneath it, so walk up.
  const categoryIds = new Set(directCategoryIds);
  for (const categoryId of directCategoryIds) {
    const found = await tx
      .select({ path: categories.path })
      .from(categories)
      .where(eq(categories.id, categoryId))
      .limit(1);
    const path = found[0]?.path ?? '/';
    for (const segment of path.split('/').filter(Boolean)) {
      categoryIds.add(Number(segment));
    }
  }

  return { categoryIds: [...categoryIds], productIds };
}

/* -------------------------------------------------------------- order fees */

export async function listOrderFees(orderId: number, tx: DbOrTx = db) {
  return tx
    .select()
    .from(orderFees)
    .where(eq(orderFees.orderId, orderId))
    .orderBy(asc(orderFees.sequence), asc(orderFees.id));
}

export async function insertOrderFees(
  rows: (typeof orderFees.$inferInsert)[],
  tx: DbOrTx = db,
) {
  if (rows.length === 0) return;
  await tx.insert(orderFees).values(rows);
}

export async function deleteOrderFees(orderId: number, tx: DbOrTx = db) {
  await tx.delete(orderFees).where(eq(orderFees.orderId, orderId));
}

export async function countOrderFees(orderId: number, tx: DbOrTx = db): Promise<number> {
  const rows = await tx
    .select({ value: count() })
    .from(orderFees)
    .where(eq(orderFees.orderId, orderId));
  return rows[0]?.value ?? 0;
}

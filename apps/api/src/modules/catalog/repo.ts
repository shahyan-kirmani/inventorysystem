import { and, asc, count, desc, eq, isNull, like, ne, or, sql, type SQL } from 'drizzle-orm';
import { db, type DbOrTx } from '../../db/client';
import { categories, productVariants, products, warehouses } from '../../db/schema/index';

/** Queries only. No business rules. */

export function combine(conditions: (SQL | undefined)[]): SQL | undefined {
  const present = conditions.filter((c): c is SQL => c !== undefined);
  if (present.length === 0) return undefined;
  if (present.length === 1) return present[0];
  return and(...present);
}

/* -------------------------------------------------------------- categories */

export async function findCategoryById(id: number, tx: DbOrTx = db) {
  const rows = await tx.select().from(categories).where(eq(categories.id, id)).limit(1);
  return rows[0] ?? null;
}

export async function findCategoryBySlug(
  parentId: number | null,
  slug: string,
  tx: DbOrTx = db,
) {
  const rows = await tx
    .select()
    .from(categories)
    .where(
      and(
        parentId === null ? isNull(categories.parentId) : eq(categories.parentId, parentId),
        eq(categories.slug, slug),
      ),
    )
    .limit(1);
  return rows[0] ?? null;
}

export async function listCategories(includeArchived: boolean, tx: DbOrTx = db) {
  return tx
    .select()
    .from(categories)
    .where(includeArchived ? undefined : eq(categories.isArchived, false))
    .orderBy(asc(categories.path), asc(categories.sortOrder), asc(categories.name));
}

export async function insertCategory(
  values: {
    parentId: number | null;
    name: string;
    slug: string;
    path: string;
    depth: number;
    sortOrder: number;
  },
  tx: DbOrTx = db,
): Promise<number> {
  const [res] = await tx.insert(categories).values(values);
  return res.insertId;
}

export async function updateCategory(
  id: number,
  values: Partial<{
    parentId: number | null;
    name: string;
    slug: string;
    path: string;
    depth: number;
    sortOrder: number;
    isArchived: boolean;
    archivedAt: string | null;
  }>,
  tx: DbOrTx = db,
) {
  await tx.update(categories).set(values).where(eq(categories.id, id));
}

/**
 * Every category beneath a subtree, found by an indexed prefix match.
 *
 * `subtreePrefix` is the ancestor's own `path` plus its id and a slash. A direct
 * child's path equals that prefix exactly, so there is deliberately no
 * exclusion here — the ancestor itself can never match, because its path stops
 * one segment short.
 */
export async function listDescendants(subtreePrefix: string, tx: DbOrTx = db) {
  return tx
    .select()
    .from(categories)
    .where(like(categories.path, `${subtreePrefix}%`))
    .orderBy(asc(categories.depth));
}

export async function countProductsInCategories(
  categoryIds: readonly number[],
  tx: DbOrTx = db,
): Promise<number> {
  if (categoryIds.length === 0) return 0;
  const rows = await tx
    .select({ value: count() })
    .from(products)
    .where(sql`${products.categoryId} in ${categoryIds}`);
  return rows[0]?.value ?? 0;
}

export async function countChildCategories(
  parentId: number,
  includeArchived: boolean,
  tx: DbOrTx = db,
): Promise<number> {
  const rows = await tx
    .select({ value: count() })
    .from(categories)
    .where(
      combine([
        eq(categories.parentId, parentId),
        includeArchived ? undefined : eq(categories.isArchived, false),
      ]),
    );
  return rows[0]?.value ?? 0;
}

/* -------------------------------------------------------------- warehouses */

export async function findWarehouseById(id: number, tx: DbOrTx = db) {
  const rows = await tx.select().from(warehouses).where(eq(warehouses.id, id)).limit(1);
  return rows[0] ?? null;
}

export async function findWarehouseByCode(code: string, tx: DbOrTx = db) {
  const rows = await tx.select().from(warehouses).where(eq(warehouses.code, code)).limit(1);
  return rows[0] ?? null;
}

export async function listWarehouses(includeArchived: boolean, tx: DbOrTx = db) {
  return tx
    .select()
    .from(warehouses)
    .where(includeArchived ? undefined : eq(warehouses.isArchived, false))
    .orderBy(desc(warehouses.isDefault), asc(warehouses.code));
}

export async function insertWarehouse(
  values: typeof warehouses.$inferInsert,
  tx: DbOrTx = db,
): Promise<number> {
  const [res] = await tx.insert(warehouses).values(values);
  return res.insertId;
}

export async function updateWarehouse(
  id: number,
  values: Partial<typeof warehouses.$inferInsert>,
  tx: DbOrTx = db,
) {
  await tx.update(warehouses).set(values).where(eq(warehouses.id, id));
}

/** Clears the default flag everywhere else so at most one warehouse holds it. */
export async function clearDefaultWarehouse(exceptId: number | null, tx: DbOrTx = db) {
  await tx
    .update(warehouses)
    .set({ isDefault: false })
    .where(
      combine([
        eq(warehouses.isDefault, true),
        exceptId === null ? undefined : ne(warehouses.id, exceptId),
      ]),
    );
}

/* ---------------------------------------------------------------- products */

export async function findProductById(id: number, tx: DbOrTx = db) {
  const rows = await tx.select().from(products).where(eq(products.id, id)).limit(1);
  return rows[0] ?? null;
}

export async function findProductBySkuPrefix(skuPrefix: string, tx: DbOrTx = db) {
  const rows = await tx
    .select()
    .from(products)
    .where(eq(products.skuPrefix, skuPrefix))
    .limit(1);
  return rows[0] ?? null;
}

export interface ProductListFilters {
  search?: string;
  categoryIds?: number[];
  brand?: string;
  includeArchived: boolean;
  page: number;
  pageSize: number;
  sort?: string;
  order: 'asc' | 'desc';
}

const PRODUCT_SORT_COLUMNS = {
  id: products.id,
  name: products.name,
  skuPrefix: products.skuPrefix,
  createdAt: products.createdAt,
} as const;

export async function listProducts(filters: ProductListFilters, tx: DbOrTx = db) {
  const where = combine([
    filters.includeArchived ? undefined : eq(products.isArchived, false),
    filters.search
      ? or(
          like(products.name, `%${filters.search}%`),
          like(products.skuPrefix, `%${filters.search}%`),
          like(products.brand, `%${filters.search}%`),
        )
      : undefined,
    filters.categoryIds && filters.categoryIds.length > 0
      ? sql`${products.categoryId} in ${filters.categoryIds}`
      : undefined,
    filters.brand ? eq(products.brand, filters.brand) : undefined,
  ]);

  const sortColumn =
    PRODUCT_SORT_COLUMNS[filters.sort as keyof typeof PRODUCT_SORT_COLUMNS] ?? products.id;
  const direction = filters.order === 'asc' ? asc : desc;

  const rows = await tx
    .select({
      id: products.id,
      categoryId: products.categoryId,
      skuPrefix: products.skuPrefix,
      name: products.name,
      description: products.description,
      brand: products.brand,
      isArchived: products.isArchived,
      archivedAt: products.archivedAt,
      createdAt: products.createdAt,
      categoryName: categories.name,
      variantCount: sql<number>`(
        select count(*) from ${productVariants}
         where ${productVariants.productId} = ${products.id}
      )`.mapWith(Number),
      activeVariantCount: sql<number>`(
        select count(*) from ${productVariants}
         where ${productVariants.productId} = ${products.id}
           and ${productVariants.isArchived} = 0
      )`.mapWith(Number),
    })
    .from(products)
    .leftJoin(categories, eq(categories.id, products.categoryId))
    .where(where)
    .orderBy(direction(sortColumn))
    .limit(filters.pageSize)
    .offset((filters.page - 1) * filters.pageSize);

  const totals = await tx.select({ value: count() }).from(products).where(where);

  return { rows, total: totals[0]?.value ?? 0 };
}

export async function insertProduct(
  values: typeof products.$inferInsert,
  tx: DbOrTx = db,
): Promise<number> {
  const [res] = await tx.insert(products).values(values);
  return res.insertId;
}

export async function updateProduct(
  id: number,
  values: Partial<typeof products.$inferInsert>,
  tx: DbOrTx = db,
) {
  await tx.update(products).set(values).where(eq(products.id, id));
}

/* ---------------------------------------------------------------- variants */

export async function findVariantById(id: number, tx: DbOrTx = db) {
  const rows = await tx
    .select()
    .from(productVariants)
    .where(eq(productVariants.id, id))
    .limit(1);
  return rows[0] ?? null;
}

export async function findVariantBySku(sku: string, tx: DbOrTx = db) {
  const rows = await tx
    .select()
    .from(productVariants)
    .where(eq(productVariants.sku, sku))
    .limit(1);
  return rows[0] ?? null;
}

export async function listVariantsByProduct(
  productId: number,
  includeArchived: boolean,
  tx: DbOrTx = db,
) {
  return tx
    .select()
    .from(productVariants)
    .where(
      combine([
        eq(productVariants.productId, productId),
        includeArchived ? undefined : eq(productVariants.isArchived, false),
      ]),
    )
    .orderBy(asc(productVariants.id));
}

export async function countActiveVariants(
  productId: number,
  tx: DbOrTx = db,
): Promise<number> {
  const rows = await tx
    .select({ value: count() })
    .from(productVariants)
    .where(
      and(eq(productVariants.productId, productId), eq(productVariants.isArchived, false)),
    );
  return rows[0]?.value ?? 0;
}

export async function insertVariant(
  values: typeof productVariants.$inferInsert,
  tx: DbOrTx = db,
): Promise<number> {
  const [res] = await tx.insert(productVariants).values(values);
  return res.insertId;
}

export async function updateVariant(
  id: number,
  values: Partial<typeof productVariants.$inferInsert>,
  tx: DbOrTx = db,
) {
  await tx.update(productVariants).set(values).where(eq(productVariants.id, id));
}

export async function setVariantsArchived(
  productId: number,
  isArchived: boolean,
  archivedAt: string | null,
  tx: DbOrTx = db,
) {
  await tx
    .update(productVariants)
    .set({ isArchived, archivedAt })
    .where(eq(productVariants.productId, productId));
}

/* ------------------------------------------------------------ barcode scan */

export interface BarcodeMatchRow {
  matched_on: 'sku' | 'barcode' | 'gtin';
  variant_id: number;
}

/**
 * Resolves a scanned code against sku, barcode or gtin in ONE statement.
 *
 * Each arm of the UNION is an equality test on its own unique index, so the
 * plan is three index seeks — never a scan of product_variants. `priority`
 * makes the precedence explicit (sku beats barcode beats gtin) rather than
 * relying on UNION ALL ordering.
 */
export async function findVariantIdByAnyCode(
  code: string,
  tx: DbOrTx = db,
): Promise<BarcodeMatchRow | null> {
  const result = await tx.execute(sql`
    select matched_on, variant_id from (
      (select 'sku'     as matched_on, ${productVariants.id} as variant_id, 1 as priority
         from ${productVariants} where ${productVariants.sku} = ${code} limit 1)
      union all
      (select 'barcode' as matched_on, ${productVariants.id} as variant_id, 2 as priority
         from ${productVariants} where ${productVariants.barcode} = ${code} limit 1)
      union all
      (select 'gtin'    as matched_on, ${productVariants.id} as variant_id, 3 as priority
         from ${productVariants} where ${productVariants.gtin} = ${code} limit 1)
    ) matches
    order by priority
    limit 1
  `);

  const rows = result[0] as unknown as BarcodeMatchRow[];
  return rows[0] ?? null;
}

/** Variant plus its product, for the barcode result. Archived rows still resolve. */
export async function findVariantWithProduct(variantId: number, tx: DbOrTx = db) {
  const rows = await tx
    .select({ variant: productVariants, product: products })
    .from(productVariants)
    .innerJoin(products, eq(products.id, productVariants.productId))
    .where(eq(productVariants.id, variantId))
    .limit(1);
  return rows[0] ?? null;
}

/**
 * Products are keyed by SKU prefix, not by name, so names are not unique in the
 * schema. The CSV importer still needs to attach several rows of one file to a
 * single product, so it matches on an exact, case-insensitive name.
 */
export async function findProductByName(name: string, tx: DbOrTx = db) {
  const rows = await tx
    .select()
    .from(products)
    .where(sql`LOWER(${products.name}) = LOWER(${name})`)
    .orderBy(asc(products.id))
    .limit(1);
  return rows[0] ?? null;
}

export interface VariantSearchFilters {
  search?: string;
  productId?: number;
  categoryId?: number;
  includeArchived: boolean;
  page: number;
  pageSize: number;
}

/**
 * A flat variant list across every product, for the pickers that need to find a
 * SKU without knowing its product first.
 *
 * Driven from product_variants rather than stock_items, so a variant that has
 * never been stocked still appears — you can raise a draft order for something
 * out of stock; it is confirming it that fails.
 */
export async function searchVariants(filters: VariantSearchFilters, tx: DbOrTx = db) {
  const where = combine([
    filters.includeArchived ? undefined : eq(productVariants.isArchived, false),
    filters.includeArchived ? undefined : eq(products.isArchived, false),
    filters.productId ? eq(productVariants.productId, filters.productId) : undefined,
    filters.categoryId ? eq(products.categoryId, filters.categoryId) : undefined,
    filters.search
      ? or(
          like(productVariants.sku, `%${filters.search}%`),
          like(productVariants.barcode, `%${filters.search}%`),
          like(products.name, `%${filters.search}%`),
          like(productVariants.name, `%${filters.search}%`),
        )
      : undefined,
  ]);

  const rows = await tx
    .select({
      id: productVariants.id,
      sku: productVariants.sku,
      name: productVariants.name,
      barcode: productVariants.barcode,
      attributes: productVariants.attributes,
      isArchived: productVariants.isArchived,
      productId: products.id,
      productName: products.name,
      categoryName: categories.name,
    })
    .from(productVariants)
    .innerJoin(products, eq(products.id, productVariants.productId))
    .leftJoin(categories, eq(categories.id, products.categoryId))
    .where(where)
    .orderBy(asc(products.name), asc(productVariants.sku))
    .limit(filters.pageSize)
    .offset((filters.page - 1) * filters.pageSize);

  const totals = await tx
    .select({ value: count() })
    .from(productVariants)
    .innerJoin(products, eq(products.id, productVariants.productId))
    .leftJoin(categories, eq(categories.id, products.categoryId))
    .where(where);

  return { rows, total: totals[0]?.value ?? 0 };
}

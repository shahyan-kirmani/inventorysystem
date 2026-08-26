import { sql } from 'drizzle-orm';
import type {
  BarcodeSearchResult,
  Category,
  CategoryNode,
  CreateCategoryBody,
  CreateProductBody,
  CreateWarehouseBody,
  GenerateVariantsBody,
  GenerateVariantsResult,
  Paginated,
  Product,
  ProductDetail,
  ProductListItem,
  ProductQuery,
  ProductVariant,
  UpdateCategoryBody,
  UpdateProductBody,
  UpdateVariantBody,
  UpdateWarehouseBody,
  VariantAttributes,
  VariantInput,
  VariantSearchQuery,
  VariantSearchRow,
  Warehouse,
} from '@inventory/shared';
import { db, type DbOrTx } from '../../db/client';
import { categories, productVariants, products, warehouses } from '../../db/schema/index';
import { withAudit, type AuditContext } from '../../lib/audit';
import { ConflictError, NotFoundError, ValidationError } from '../../lib/errors';
import {
  cartesianAttributes,
  deriveSkuPrefix,
  generateSku,
  hashAttributes,
  isValidGtin,
  normaliseAttributes,
} from './sku';
import * as inventoryRepo from '../inventory/repo';
import * as listingsRepo from '../listings/repo';
import * as repo from './repo';

/* ------------------------------------------------------------------ shared */

function nowSql(): string {
  return new Date().toISOString().slice(0, 23).replace('T', ' ');
}

export function slugify(value: string): string {
  const slug = value
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return slug.length > 0 ? slug.slice(0, 160) : 'item';
}

function isDuplicateKey(err: unknown): boolean {
  return (err as { code?: string })?.code === 'ER_DUP_ENTRY';
}

/** Turns a duplicate-key failure into a domain error naming the field. */
export function asConflict(err: unknown, fallback: string): never {
  if (isDuplicateKey(err)) {
    const message = String((err as { sqlMessage?: string }).sqlMessage ?? '');
    if (message.includes('sku_uq')) throw new ConflictError('That SKU is already in use');
    if (message.includes('barcode_uq')) throw new ConflictError('That barcode is already in use');
    if (message.includes('gtin_uq')) throw new ConflictError('That GTIN is already in use');
    if (message.includes('attrs_uq')) {
      throw new ConflictError('This product already has a variant with those attributes');
    }
    if (message.includes('sku_prefix_uq')) {
      throw new ConflictError('That SKU prefix is already in use');
    }
    if (message.includes('slug_uq')) {
      throw new ConflictError('A sibling category already uses that slug');
    }
    if (message.includes('warehouses_code_uq')) {
      throw new ConflictError('That warehouse code is already in use');
    }
    throw new ConflictError(fallback);
  }
  throw err;
}

/* -------------------------------------------------------------- categories */

function toCategory(row: typeof categories.$inferSelect): Category {
  return {
    id: row.id,
    parentId: row.parentId,
    name: row.name,
    slug: row.slug,
    path: row.path,
    depth: row.depth,
    sortOrder: row.sortOrder,
    isArchived: row.isArchived,
    archivedAt: row.archivedAt,
    createdAt: row.createdAt,
  };
}

/** Rows come back ordered by path, so a single pass builds the tree. */
export function buildCategoryTree(rows: Category[]): CategoryNode[] {
  const nodes = new Map<number, CategoryNode>();
  for (const row of rows) nodes.set(row.id, { ...row, children: [] });

  const roots: CategoryNode[] = [];
  for (const node of nodes.values()) {
    const parent = node.parentId === null ? null : nodes.get(node.parentId);
    if (parent) parent.children.push(node);
    else roots.push(node);
  }
  return roots;
}

export async function listCategoryTree(includeArchived: boolean): Promise<CategoryNode[]> {
  const rows = await repo.listCategories(includeArchived);
  return buildCategoryTree(rows.map(toCategory));
}

export async function getCategory(id: number): Promise<Category> {
  const row = await repo.findCategoryById(id);
  if (!row) throw new NotFoundError('Category', id);
  return toCategory(row);
}

async function resolveParent(
  parentId: number | null,
  tx: DbOrTx,
): Promise<{ path: string; depth: number }> {
  if (parentId === null) return { path: '/', depth: 0 };

  const parent = await repo.findCategoryById(parentId, tx);
  if (!parent) throw new NotFoundError('Parent category', parentId);
  if (parent.isArchived) {
    throw new ValidationError('Cannot nest a category under an archived parent');
  }
  return { path: `${parent.path}${parent.id}/`, depth: parent.depth + 1 };
}

export async function createCategory(
  input: CreateCategoryBody,
  ctx: AuditContext,
): Promise<Category> {
  const slug = input.slug ?? slugify(input.name);

  const id = await db
    .transaction(async (tx) => {
      const { path, depth } = await resolveParent(input.parentId, tx);

      return withAudit(
        tx,
        {
          entityType: 'category',
          action: 'create',
          entityIdFrom: (newId: number) => newId,
          afterFrom: (newId: number) => ({ id: newId, ...input, slug, path, depth }),
          context: ctx,
        },
        (t) =>
          repo.insertCategory(
            {
              parentId: input.parentId,
              name: input.name,
              slug,
              path,
              depth,
              sortOrder: input.sortOrder,
            },
            t,
          ),
      );
    })
    .catch((err) => asConflict(err, 'Category conflicts with an existing one'));

  return getCategory(id);
}

export async function updateCategoryDetails(
  id: number,
  input: UpdateCategoryBody,
  ctx: AuditContext,
): Promise<Category> {
  await db
    .transaction(async (tx) => {
      const before = await repo.findCategoryById(id, tx);
      if (!before) throw new NotFoundError('Category', id);

      const values: Parameters<typeof repo.updateCategory>[1] = {};
      if (input.name !== undefined) values.name = input.name;
      if (input.slug !== undefined) values.slug = input.slug;
      if (input.sortOrder !== undefined) values.sortOrder = input.sortOrder;

      // Reparenting rewrites this category's path and every descendant's.
      if (input.parentId !== undefined && input.parentId !== before.parentId) {
        if (input.parentId === id) {
          throw new ValidationError('A category cannot be its own parent');
        }

        const { path, depth } = await resolveParent(input.parentId, tx);
        const newPath = `${path}${id}/`;
        const oldPath = `${before.path}${id}/`;

        if (newPath.startsWith(oldPath)) {
          throw new ValidationError('Cannot move a category beneath one of its own descendants');
        }

        values.parentId = input.parentId;
        values.path = path;
        values.depth = depth;

        await tx.execute(sql`
          update ${categories}
             set ${categories.path} = concat(${newPath}, substring(${categories.path}, ${oldPath.length + 1})),
                 ${categories.depth} = ${categories.depth} + ${depth + 1 - before.depth - 1}
           where ${categories.path} like ${`${oldPath}%`}
        `);
      }

      await withAudit(
        tx,
        {
          entityType: 'category',
          action: 'update',
          entityId: id,
          before: toCategory(before),
          after: values,
          context: ctx,
        },
        (t) => repo.updateCategory(id, values, t),
      );
    })
    .catch((err) => asConflict(err, 'Category conflicts with an existing one'));

  return getCategory(id);
}

export async function setCategoryArchived(
  id: number,
  isArchived: boolean,
  ctx: AuditContext,
): Promise<Category> {
  await db.transaction(async (tx) => {
    const before = await repo.findCategoryById(id, tx);
    if (!before) throw new NotFoundError('Category', id);
    if (before.isArchived === isArchived) return;

    if (isArchived) {
      const children = await repo.countChildCategories(id, false, tx);
      if (children > 0) {
        throw new ValidationError('Archive or move the child categories first', { children });
      }
      const productCount = await repo.countProductsInCategories([id], tx);
      if (productCount > 0) {
        throw new ValidationError('Move the products in this category first', { productCount });
      }
    } else if (before.parentId !== null) {
      const parent = await repo.findCategoryById(before.parentId, tx);
      if (parent?.isArchived) {
        throw new ValidationError('Restore the parent category first');
      }
    }

    await withAudit(
      tx,
      {
        entityType: 'category',
        action: isArchived ? 'archive' : 'restore',
        entityId: id,
        before: { isArchived: before.isArchived },
        after: { isArchived },
        context: ctx,
      },
      (t) => repo.updateCategory(id, { isArchived, archivedAt: isArchived ? nowSql() : null }, t),
    );
  });

  return getCategory(id);
}

/* -------------------------------------------------------------- warehouses */

function toWarehouse(row: typeof warehouses.$inferSelect): Warehouse {
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    addressLine1: row.addressLine1,
    addressLine2: row.addressLine2,
    city: row.city,
    postcode: row.postcode,
    country: row.country,
    isDefault: row.isDefault,
    isArchived: row.isArchived,
    archivedAt: row.archivedAt,
    createdAt: row.createdAt,
  };
}

export async function listWarehouses(includeArchived: boolean): Promise<Warehouse[]> {
  const rows = await repo.listWarehouses(includeArchived);
  return rows.map(toWarehouse);
}

export async function getWarehouse(id: number): Promise<Warehouse> {
  const row = await repo.findWarehouseById(id);
  if (!row) throw new NotFoundError('Warehouse', id);
  return toWarehouse(row);
}

export async function createWarehouse(
  input: CreateWarehouseBody,
  ctx: AuditContext,
): Promise<Warehouse> {
  const id = await db
    .transaction(async (tx) =>
      withAudit(
        tx,
        {
          entityType: 'warehouse',
          action: 'create',
          entityIdFrom: (newId: number) => newId,
          afterFrom: (newId: number) => ({ id: newId, ...input }),
          context: ctx,
        },
        async (t) => {
          if (input.isDefault) await repo.clearDefaultWarehouse(null, t);
          return repo.insertWarehouse(input, t);
        },
      ),
    )
    .catch((err) => asConflict(err, 'Warehouse conflicts with an existing one'));

  return getWarehouse(id);
}

export async function updateWarehouseDetails(
  id: number,
  input: UpdateWarehouseBody,
  ctx: AuditContext,
): Promise<Warehouse> {
  await db
    .transaction(async (tx) => {
      const before = await repo.findWarehouseById(id, tx);
      if (!before) throw new NotFoundError('Warehouse', id);

      await withAudit(
        tx,
        {
          entityType: 'warehouse',
          action: 'update',
          entityId: id,
          before: toWarehouse(before),
          after: input,
          context: ctx,
        },
        async (t) => {
          if (input.isDefault === true) await repo.clearDefaultWarehouse(id, t);
          await repo.updateWarehouse(id, input, t);
        },
      );
    })
    .catch((err) => asConflict(err, 'Warehouse conflicts with an existing one'));

  return getWarehouse(id);
}

export async function setWarehouseArchived(
  id: number,
  isArchived: boolean,
  ctx: AuditContext,
): Promise<Warehouse> {
  await db.transaction(async (tx) => {
    const before = await repo.findWarehouseById(id, tx);
    if (!before) throw new NotFoundError('Warehouse', id);
    if (before.isArchived === isArchived) return;

    if (isArchived && before.isDefault) {
      throw new ValidationError('Make another warehouse the default before archiving this one');
    }

    await withAudit(
      tx,
      {
        entityType: 'warehouse',
        action: isArchived ? 'archive' : 'restore',
        entityId: id,
        before: { isArchived: before.isArchived },
        after: { isArchived },
        context: ctx,
      },
      (t) => repo.updateWarehouse(id, { isArchived, archivedAt: isArchived ? nowSql() : null }, t),
    );
  });

  return getWarehouse(id);
}

/* ---------------------------------------------------------------- variants */

function toVariant(row: typeof productVariants.$inferSelect): ProductVariant {
  return {
    id: row.id,
    productId: row.productId,
    sku: row.sku,
    barcode: row.barcode,
    gtin: row.gtin,
    name: row.name,
    attributes: row.attributes ?? null,
    weightGrams: row.weightGrams,
    isArchived: row.isArchived,
    archivedAt: row.archivedAt,
    createdAt: row.createdAt,
  };
}

function assertGtin(gtin: string | null | undefined): void {
  if (gtin && !isValidGtin(gtin)) {
    throw new ValidationError('GTIN check digit is invalid', { gtin });
  }
}

/** Builds an insertable variant row: normalises attributes, generates the SKU. */
export function buildVariantRow(
  productId: number,
  skuPrefix: string,
  input: VariantInput,
): typeof productVariants.$inferInsert {
  const attributes = normaliseAttributes(input.attributes ?? {});
  assertGtin(input.gtin);

  return {
    productId,
    // A caller-supplied SKU always wins over the generated one.
    sku: (input.sku ?? generateSku(skuPrefix, attributes)).toUpperCase(),
    barcode: input.barcode ?? null,
    gtin: input.gtin ?? null,
    name: input.name ?? null,
    attributes,
    attributesHash: hashAttributes(attributes),
    weightGrams: input.weightGrams ?? null,
  };
}

export async function getVariant(id: number): Promise<ProductVariant> {
  const row = await repo.findVariantById(id);
  if (!row) throw new NotFoundError('Variant', id);
  return toVariant(row);
}

export async function listVariants(
  productId: number,
  includeArchived: boolean,
): Promise<ProductVariant[]> {
  const product = await repo.findProductById(productId);
  if (!product) throw new NotFoundError('Product', productId);
  const rows = await repo.listVariantsByProduct(productId, includeArchived);
  return rows.map(toVariant);
}

export async function addVariant(
  productId: number,
  input: VariantInput,
  ctx: AuditContext,
): Promise<ProductVariant> {
  const id = await db
    .transaction(async (tx) => {
      const product = await repo.findProductById(productId, tx);
      if (!product) throw new NotFoundError('Product', productId);
      if (product.isArchived) {
        throw new ValidationError('Cannot add a variant to an archived product');
      }

      const row = buildVariantRow(productId, product.skuPrefix, input);

      return withAudit(
        tx,
        {
          entityType: 'variant',
          action: 'create',
          entityIdFrom: (newId: number) => newId,
          afterFrom: (newId: number) => ({ id: newId, ...row }),
          context: ctx,
        },
        (t) => repo.insertVariant(row, t),
      );
    })
    .catch((err) => asConflict(err, 'Variant conflicts with an existing one'));

  return getVariant(id);
}

export async function updateVariantDetails(
  id: number,
  input: UpdateVariantBody,
  ctx: AuditContext,
): Promise<ProductVariant> {
  await db
    .transaction(async (tx) => {
      const before = await repo.findVariantById(id, tx);
      if (!before) throw new NotFoundError('Variant', id);

      const values: Partial<typeof productVariants.$inferInsert> = {};
      if (input.sku !== undefined) values.sku = input.sku.toUpperCase();
      if (input.barcode !== undefined) values.barcode = input.barcode ?? null;
      if (input.name !== undefined) values.name = input.name ?? null;
      if (input.weightGrams !== undefined) values.weightGrams = input.weightGrams ?? null;
      if (input.gtin !== undefined) {
        assertGtin(input.gtin);
        values.gtin = input.gtin ?? null;
      }
      if (input.attributes !== undefined) {
        const attributes = normaliseAttributes(input.attributes);
        values.attributes = attributes;
        values.attributesHash = hashAttributes(attributes);
      }

      await withAudit(
        tx,
        {
          entityType: 'variant',
          action: 'update',
          entityId: id,
          before: toVariant(before),
          after: values,
          context: ctx,
        },
        (t) => repo.updateVariant(id, values, t),
      );
    })
    .catch((err) => asConflict(err, 'Variant conflicts with an existing one'));

  return getVariant(id);
}

export async function setVariantArchived(
  id: number,
  isArchived: boolean,
  ctx: AuditContext,
): Promise<ProductVariant> {
  await db.transaction(async (tx) => {
    const before = await repo.findVariantById(id, tx);
    if (!before) throw new NotFoundError('Variant', id);
    if (before.isArchived === isArchived) return;

    const product = await repo.findProductById(before.productId, tx);
    if (!product) throw new NotFoundError('Product', before.productId);

    if (isArchived && !product.isArchived) {
      // Every product keeps at least one live variant; archive the product itself
      // to retire the last one.
      const active = await repo.countActiveVariants(before.productId, tx);
      if (active <= 1) {
        throw new ValidationError(
          'This is the product’s last active variant — archive the product instead',
        );
      }
    }

    if (!isArchived && product.isArchived) {
      throw new ValidationError('Restore the product before restoring this variant');
    }

    await withAudit(
      tx,
      {
        entityType: 'variant',
        action: isArchived ? 'archive' : 'restore',
        entityId: id,
        before: { isArchived: before.isArchived },
        after: { isArchived },
        context: ctx,
      },
      (t) => repo.updateVariant(id, { isArchived, archivedAt: isArchived ? nowSql() : null }, t),
    );
  });

  return getVariant(id);
}

/**
 * Cartesian generator. Combinations that already exist on the product are
 * reported as skipped rather than failing the whole request, so the endpoint is
 * safe to re-run after adding a value to an axis.
 */
export async function generateVariants(
  productId: number,
  input: GenerateVariantsBody,
  ctx: AuditContext,
): Promise<GenerateVariantsResult> {
  const combinations = cartesianAttributes(input.axes).map(normaliseAttributes);

  if (combinations.length > 200) {
    throw new ValidationError('That would create more than 200 variants', {
      total: combinations.length,
    });
  }

  const product = await repo.findProductById(productId);
  if (!product) throw new NotFoundError('Product', productId);
  if (product.isArchived) {
    throw new ValidationError('Cannot generate variants for an archived product');
  }

  const existing = await repo.listVariantsByProduct(productId, true);
  const existingHashes = new Set(existing.map((v) => v.attributesHash));

  const skipped: GenerateVariantsResult['skipped'] = [];
  const toCreate: VariantAttributes[] = [];

  for (const attributes of combinations) {
    if (existingHashes.has(hashAttributes(attributes))) {
      skipped.push({ attributes, reason: 'already exists' });
    } else {
      toCreate.push(attributes);
    }
  }

  if (input.dryRun) {
    return { created: [], skipped, total: combinations.length };
  }

  const createdIds = await db
    .transaction(async (tx) =>
      withAudit(
        tx,
        {
          entityType: 'product',
          action: 'update',
          entityId: productId,
          after: { generatedVariants: toCreate.length, axes: input.axes },
          context: ctx,
        },
        async (t) => {
          const ids: number[] = [];
          for (const attributes of toCreate) {
            const row = buildVariantRow(productId, product.skuPrefix, { attributes });
            ids.push(await repo.insertVariant(row, t));
          }
          return ids;
        },
      ),
    )
    .catch((err) => asConflict(err, 'Generated variants conflict with existing ones'));

  const created = await Promise.all(createdIds.map((id) => getVariant(id)));
  return { created, skipped, total: combinations.length };
}

/* ---------------------------------------------------------------- products */

function toProduct(row: typeof products.$inferSelect): Product {
  return {
    id: row.id,
    categoryId: row.categoryId,
    skuPrefix: row.skuPrefix,
    name: row.name,
    description: row.description,
    brand: row.brand,
    isArchived: row.isArchived,
    archivedAt: row.archivedAt,
    createdAt: row.createdAt,
  };
}

/** Ensures a derived SKU prefix is unique by appending a counter. */
export async function uniqueSkuPrefix(base: string, tx: DbOrTx): Promise<string> {
  for (let suffix = 0; suffix < 100; suffix += 1) {
    const candidate = suffix === 0 ? base : `${base}${suffix}`;
    const existing = await repo.findProductBySkuPrefix(candidate, tx);
    if (!existing) return candidate;
  }
  throw new ConflictError('Could not derive a free SKU prefix; supply one explicitly');
}

export async function createProduct(
  input: CreateProductBody,
  ctx: AuditContext,
): Promise<ProductDetail> {
  const id = await db
    .transaction(async (tx) => {
      if (input.categoryId !== null) {
        const category = await repo.findCategoryById(input.categoryId, tx);
        if (!category) throw new NotFoundError('Category', input.categoryId);
        if (category.isArchived) {
          throw new ValidationError('Cannot file a product under an archived category');
        }
      }

      const skuPrefix =
        input.skuPrefix ?? (await uniqueSkuPrefix(deriveSkuPrefix(input.name), tx));

      // Load-bearing rule: a product always has at least one variant, so an
      // empty list becomes a single attribute-less default variant.
      const variantInputs: VariantInput[] =
        input.variants && input.variants.length > 0 ? input.variants : [{ attributes: {} }];

      return withAudit(
        tx,
        {
          entityType: 'product',
          action: 'create',
          entityIdFrom: (newId: number) => newId,
          afterFrom: (newId: number) => ({
            id: newId,
            name: input.name,
            skuPrefix,
            categoryId: input.categoryId,
            variantCount: variantInputs.length,
          }),
          context: ctx,
        },
        async (t) => {
          const productId = await repo.insertProduct(
            {
              name: input.name,
              skuPrefix,
              categoryId: input.categoryId,
              description: input.description ?? null,
              brand: input.brand ?? null,
            },
            t,
          );

          for (const variant of variantInputs) {
            await repo.insertVariant(buildVariantRow(productId, skuPrefix, variant), t);
          }

          return productId;
        },
      );
    })
    .catch((err) => asConflict(err, 'Product conflicts with an existing one'));

  return getProduct(id, true);
}

export async function getProduct(id: number, includeArchived = true): Promise<ProductDetail> {
  const row = await repo.findProductById(id);
  if (!row) throw new NotFoundError('Product', id);

  const category = row.categoryId === null ? null : await repo.findCategoryById(row.categoryId);
  const variants = await repo.listVariantsByProduct(id, includeArchived);

  return {
    ...toProduct(row),
    categoryName: category?.name ?? null,
    variants: variants.map(toVariant),
  };
}

export async function listProducts(query: ProductQuery): Promise<Paginated<ProductListItem>> {
  let categoryIds: number[] | undefined;

  if (query.categoryId !== undefined) {
    const category = await repo.findCategoryById(query.categoryId);
    if (!category) throw new NotFoundError('Category', query.categoryId);

    categoryIds = [category.id];
    if (query.includeSubcategories) {
      const descendants = await repo.listDescendants(`${category.path}${category.id}/`);
      categoryIds.push(...descendants.map((d) => d.id));
    }
  }

  const { rows, total } = await repo.listProducts({
    search: query.search,
    categoryIds,
    brand: query.brand,
    includeArchived: query.includeArchived,
    page: query.page,
    pageSize: query.pageSize,
    sort: query.sort,
    order: query.order,
  });

  return {
    data: rows,
    meta: {
      page: query.page,
      pageSize: query.pageSize,
      total,
      totalPages: Math.max(1, Math.ceil(total / query.pageSize)),
    },
  };
}

export async function updateProductDetails(
  id: number,
  input: UpdateProductBody,
  ctx: AuditContext,
): Promise<ProductDetail> {
  await db
    .transaction(async (tx) => {
      const before = await repo.findProductById(id, tx);
      if (!before) throw new NotFoundError('Product', id);

      if (input.categoryId !== undefined && input.categoryId !== null) {
        const category = await repo.findCategoryById(input.categoryId, tx);
        if (!category) throw new NotFoundError('Category', input.categoryId);
        if (category.isArchived) {
          throw new ValidationError('Cannot file a product under an archived category');
        }
      }

      await withAudit(
        tx,
        {
          entityType: 'product',
          action: 'update',
          entityId: id,
          before: toProduct(before),
          after: input,
          context: ctx,
        },
        (t) => repo.updateProduct(id, input, t),
      );
    })
    .catch((err) => asConflict(err, 'Product conflicts with an existing one'));

  return getProduct(id);
}

/**
 * Archiving a product archives its variants with it, so nothing is left
 * selectable under a retired product. Restoring reverses both.
 */
export async function setProductArchived(
  id: number,
  isArchived: boolean,
  ctx: AuditContext,
): Promise<ProductDetail> {
  await db.transaction(async (tx) => {
    const before = await repo.findProductById(id, tx);
    if (!before) throw new NotFoundError('Product', id);
    if (before.isArchived === isArchived) return;

    const archivedAt = isArchived ? nowSql() : null;

    await withAudit(
      tx,
      {
        entityType: 'product',
        action: isArchived ? 'archive' : 'restore',
        entityId: id,
        before: { isArchived: before.isArchived },
        after: { isArchived, cascadedToVariants: true },
        context: ctx,
      },
      async (t) => {
        await repo.updateProduct(id, { isArchived, archivedAt }, t);
        await repo.setVariantsArchived(id, isArchived, archivedAt, t);
      },
    );
  });

  return getProduct(id);
}

/* ------------------------------------------------------------ barcode scan */

export async function searchByBarcode(
  code: string,
  includeArchived: boolean,
): Promise<BarcodeSearchResult> {
  const match = await repo.findVariantIdByAnyCode(code.trim());
  if (!match) throw new NotFoundError('No variant matches that code');

  const row = await repo.findVariantWithProduct(match.variant_id);
  if (!row) throw new NotFoundError('No variant matches that code');

  if (row.variant.isArchived && !includeArchived) {
    throw new NotFoundError('No active variant matches that code');
  }

  return {
    matchedOn: match.matched_on,
    variant: toVariant(row.variant),
    product: toProduct(row.product),
  };
}

/* --------------------------------------------------------- variant search */

/**
 * The flat variant picker.
 *
 * Stock and listing price are enrichment, not the point: the caller passes a
 * warehouse and a platform when it has one, and the router decides whether the
 * signed-in user is allowed to see each. A warehouse operator holds stock:read
 * but not listing:read, so they get quantities and no prices — the same split
 * the rest of the system draws.
 */
export async function searchVariants(
  query: VariantSearchQuery,
  include: { stock: boolean; listings: boolean },
): Promise<Paginated<VariantSearchRow>> {
  const { rows, total } = await repo.searchVariants({
    search: query.search,
    productId: query.productId,
    categoryId: query.categoryId,
    includeArchived: query.includeArchived,
    page: query.page,
    pageSize: query.pageSize,
  });

  const variantIds = rows.map((row) => row.id);

  const stockByVariant =
    include.stock && query.warehouseId !== undefined
      ? new Map(
          (await inventoryRepo.listStockForVariants(variantIds, query.warehouseId)).map((s) => [
            s.variantId,
            s,
          ]),
        )
      : null;

  const listingByVariant =
    include.listings && query.platformId !== undefined
      ? new Map(
          (await listingsRepo.listListingsForVariants(variantIds, query.platformId)).map((l) => [
            l.variantId,
            l,
          ]),
        )
      : null;

  const data: VariantSearchRow[] = rows.map((row) => {
    // A variant never stocked in this warehouse reads as zero, not as unknown.
    const stock = stockByVariant?.get(row.id) ?? (stockByVariant ? { onHand: 0, reserved: 0 } : null);
    const listing = listingByVariant?.get(row.id) ?? null;

    return {
      id: row.id,
      sku: row.sku,
      name: row.name,
      barcode: row.barcode,
      attributes: row.attributes ?? null,
      productId: row.productId,
      productName: row.productName,
      categoryName: row.categoryName,
      isArchived: row.isArchived,
      onHand: stock ? stock.onHand : null,
      reserved: stock ? stock.reserved : null,
      available: stock ? stock.onHand - stock.reserved : null,
      listingId: listing?.id ?? null,
      listingPrice: listing?.price ?? null,
      listingCurrency: listing?.currency ?? null,
    };
  });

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

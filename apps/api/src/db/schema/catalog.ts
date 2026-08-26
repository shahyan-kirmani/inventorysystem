import {
  type AnyMySqlColumn,
  boolean,
  index,
  int,
  json,
  mysqlTable,
  smallint,
  timestamp,
  uniqueIndex,
  varchar,
} from 'drizzle-orm/mysql-core';
import { relations, sql, type SQL } from 'drizzle-orm';
import { createdAt, updatedAt } from './columns';

/**
 * Category tree. `path` is a materialised path of ancestor ids ("/1/4/9/")
 * so a subtree query is one indexed prefix match instead of a recursive join.
 * It is derived, never client-supplied, and rewritten for every descendant when
 * a category is reparented.
 */
export const categories = mysqlTable(
  'categories',
  {
    id: int('id').autoincrement().primaryKey(),
    parentId: int('parent_id').references((): AnyMySqlColumn => categories.id, {
      onDelete: 'restrict',
    }),
    name: varchar('name', { length: 160 }).notNull(),
    slug: varchar('slug', { length: 160 }).notNull(),
    path: varchar('path', { length: 512 }).notNull().default('/'),
    depth: smallint('depth').notNull().default(0),
    sortOrder: smallint('sort_order').notNull().default(0),
    /**
     * MySQL permits duplicate NULLs in a unique index, so
     * `categories_parent_slug_uq` does not constrain root categories. This
     * column carries the slug only for roots, making them unique too.
     */
    rootSlug: varchar('root_slug', { length: 160 }).generatedAlwaysAs(
      (): SQL => sql`(case when ${categories.parentId} is null then ${categories.slug} else null end)`,
      { mode: 'stored' },
    ),
    isArchived: boolean('is_archived').notNull().default(false),
    archivedAt: timestamp('archived_at', { mode: 'string', fsp: 3 }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('categories_parent_slug_uq').on(t.parentId, t.slug),
    uniqueIndex('categories_root_slug_uq').on(t.rootSlug),
    index('categories_path_idx').on(t.path),
    index('categories_parent_idx').on(t.parentId),
  ],
);

export const warehouses = mysqlTable(
  'warehouses',
  {
    id: int('id').autoincrement().primaryKey(),
    code: varchar('code', { length: 32 }).notNull(),
    name: varchar('name', { length: 160 }).notNull(),
    addressLine1: varchar('address_line1', { length: 200 }),
    addressLine2: varchar('address_line2', { length: 200 }),
    city: varchar('city', { length: 120 }),
    postcode: varchar('postcode', { length: 32 }),
    country: varchar('country', { length: 2 }),
    isDefault: boolean('is_default').notNull().default(false),
    isArchived: boolean('is_archived').notNull().default(false),
    archivedAt: timestamp('archived_at', { mode: 'string', fsp: 3 }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('warehouses_code_uq').on(t.code),
    index('warehouses_archived_idx').on(t.isArchived),
  ],
);

/**
 * `skuPrefix` seeds generated variant SKUs. Products are never hard-deleted
 * (hard rule 10) — they archive, and every FK pointing at them is RESTRICT.
 */
export const products = mysqlTable(
  'products',
  {
    id: int('id').autoincrement().primaryKey(),
    categoryId: int('category_id').references(() => categories.id, { onDelete: 'restrict' }),
    skuPrefix: varchar('sku_prefix', { length: 32 }).notNull(),
    name: varchar('name', { length: 250 }).notNull(),
    description: varchar('description', { length: 2000 }),
    brand: varchar('brand', { length: 120 }),
    isArchived: boolean('is_archived').notNull().default(false),
    archivedAt: timestamp('archived_at', { mode: 'string', fsp: 3 }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('products_sku_prefix_uq').on(t.skuPrefix),
    index('products_category_idx').on(t.categoryId),
    index('products_archived_idx').on(t.isArchived),
    index('products_name_idx').on(t.name),
  ],
);

/**
 * Every product has at least one variant, even with no variations — the rest of
 * the system (stock, orders, listings, costs) only ever references variants.
 *
 * `attributesHash` is a SHA-256 of the normalised attributes map. MySQL cannot
 * unique-index a JSON column, so the hash is what stops the same attribute
 * combination being created twice under one product.
 *
 * `barcode` and `gtin` are separately unique and separately indexed so the
 * barcode lookup resolves sku/barcode/gtin without a table scan.
 */
export const productVariants = mysqlTable(
  'product_variants',
  {
    id: int('id').autoincrement().primaryKey(),
    productId: int('product_id')
      .notNull()
      .references(() => products.id, { onDelete: 'restrict' }),
    sku: varchar('sku', { length: 64 }).notNull(),
    barcode: varchar('barcode', { length: 64 }),
    gtin: varchar('gtin', { length: 14 }),
    name: varchar('name', { length: 250 }),
    attributes: json('attributes').$type<Record<string, string>>(),
    attributesHash: varchar('attributes_hash', { length: 64 }).notNull(),
    weightGrams: int('weight_grams'),
    isArchived: boolean('is_archived').notNull().default(false),
    archivedAt: timestamp('archived_at', { mode: 'string', fsp: 3 }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('product_variants_sku_uq').on(t.sku),
    uniqueIndex('product_variants_barcode_uq').on(t.barcode),
    uniqueIndex('product_variants_gtin_uq').on(t.gtin),
    uniqueIndex('product_variants_attrs_uq').on(t.productId, t.attributesHash),
    index('product_variants_product_idx').on(t.productId),
    index('product_variants_archived_idx').on(t.isArchived),
  ],
);

export const categoriesRelations = relations(categories, ({ one, many }) => ({
  parent: one(categories, {
    fields: [categories.parentId],
    references: [categories.id],
    relationName: 'category_parent',
  }),
  children: many(categories, { relationName: 'category_parent' }),
  products: many(products),
}));

export const productsRelations = relations(products, ({ one, many }) => ({
  category: one(categories, { fields: [products.categoryId], references: [categories.id] }),
  variants: many(productVariants),
}));

export const productVariantsRelations = relations(productVariants, ({ one }) => ({
  product: one(products, { fields: [productVariants.productId], references: [products.id] }),
}));

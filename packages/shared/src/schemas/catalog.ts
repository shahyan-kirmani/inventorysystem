import { z } from 'zod';
import { moneyString, paginationQuery } from './common';

/* ------------------------------------------------------------------ shared */

export const slug = z
  .string()
  .trim()
  .min(1)
  .max(160)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'must be lowercase words separated by hyphens');

export const skuPrefix = z
  .string()
  .trim()
  .min(2)
  .max(32)
  .regex(/^[A-Z0-9][A-Z0-9-]*$/, 'must be uppercase letters, digits and hyphens');

export const sku = z.string().trim().min(1).max(64).regex(/^[A-Z0-9][A-Z0-9._-]*$/i);

export const barcode = z.string().trim().min(4).max(64);

/** GTIN-8, 12, 13 or 14. The check digit is validated in the service. */
export const gtin = z
  .string()
  .trim()
  .regex(/^\d{8}$|^\d{12,14}$/, 'must be 8, 12, 13 or 14 digits');

/** Variant attributes are a flat map: { Colour: "Red", Size: "L" }. */
export const variantAttributes = z
  .record(z.string().trim().min(1).max(60), z.string().trim().min(1).max(80))
  .refine((v) => Object.keys(v).length <= 12, 'at most 12 attributes per variant');

export type VariantAttributes = z.infer<typeof variantAttributes>;

const archiveFilter = z.object({
  /** Archived rows are hidden from pickers by default but stay fully readable. */
  includeArchived: z
    .union([z.boolean(), z.enum(['true', 'false'])])
    .default(false)
    .transform((v) => v === true || v === 'true'),
});

/* -------------------------------------------------------------- categories */

export const createCategoryBody = z.object({
  name: z.string().trim().min(1).max(160),
  slug: slug.optional(),
  parentId: z.number().int().positive().nullable().default(null),
  sortOrder: z.number().int().min(-32768).max(32767).default(0),
});
export type CreateCategoryBody = z.infer<typeof createCategoryBody>;

export const updateCategoryBody = z
  .object({
    name: z.string().trim().min(1).max(160).optional(),
    slug: slug.optional(),
    parentId: z.number().int().positive().nullable().optional(),
    sortOrder: z.number().int().min(-32768).max(32767).optional(),
  })
  .refine((v) => Object.keys(v).length > 0, 'no fields to update');
export type UpdateCategoryBody = z.infer<typeof updateCategoryBody>;

export const category = z.object({
  id: z.number().int(),
  parentId: z.number().int().nullable(),
  name: z.string(),
  slug: z.string(),
  path: z.string(),
  depth: z.number().int(),
  sortOrder: z.number().int(),
  isArchived: z.boolean(),
  archivedAt: z.string().nullable(),
  createdAt: z.string(),
});
export type Category = z.infer<typeof category>;

export type CategoryNode = Category & { children: CategoryNode[] };

export const categoryQuery = archiveFilter;
export type CategoryQuery = z.infer<typeof categoryQuery>;

/* -------------------------------------------------------------- warehouses */

export const createWarehouseBody = z.object({
  code: z
    .string()
    .trim()
    .min(1)
    .max(32)
    .regex(/^[A-Z0-9-]+$/, 'uppercase letters, digits and hyphens'),
  name: z.string().trim().min(1).max(160),
  addressLine1: z.string().trim().max(200).nullish(),
  addressLine2: z.string().trim().max(200).nullish(),
  city: z.string().trim().max(120).nullish(),
  postcode: z.string().trim().max(32).nullish(),
  country: z.string().trim().length(2).toUpperCase().nullish(),
  isDefault: z.boolean().default(false),
});
export type CreateWarehouseBody = z.infer<typeof createWarehouseBody>;

export const updateWarehouseBody = createWarehouseBody
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'no fields to update');
export type UpdateWarehouseBody = z.infer<typeof updateWarehouseBody>;

export const warehouse = z.object({
  id: z.number().int(),
  code: z.string(),
  name: z.string(),
  addressLine1: z.string().nullable(),
  addressLine2: z.string().nullable(),
  city: z.string().nullable(),
  postcode: z.string().nullable(),
  country: z.string().nullable(),
  isDefault: z.boolean(),
  isArchived: z.boolean(),
  archivedAt: z.string().nullable(),
  createdAt: z.string(),
});
export type Warehouse = z.infer<typeof warehouse>;

export const warehouseQuery = archiveFilter;
export type WarehouseQuery = z.infer<typeof warehouseQuery>;

/* ---------------------------------------------------------------- variants */

/** SKU may always be overridden by hand; omit it and one is generated. */
export const variantInput = z.object({
  sku: sku.optional(),
  barcode: barcode.nullish(),
  gtin: gtin.nullish(),
  name: z.string().trim().max(250).nullish(),
  attributes: variantAttributes.default({}),
  weightGrams: z.number().int().nonnegative().max(10000000).nullish(),
});
export type VariantInput = z.infer<typeof variantInput>;

export const updateVariantBody = z
  .object({
    sku: sku.optional(),
    barcode: barcode.nullish(),
    gtin: gtin.nullish(),
    name: z.string().trim().max(250).nullish(),
    attributes: variantAttributes.optional(),
    weightGrams: z.number().int().nonnegative().max(10000000).nullish(),
  })
  .refine((v) => Object.keys(v).length > 0, 'no fields to update');
export type UpdateVariantBody = z.infer<typeof updateVariantBody>;

export const productVariant = z.object({
  id: z.number().int(),
  productId: z.number().int(),
  sku: z.string(),
  barcode: z.string().nullable(),
  gtin: z.string().nullable(),
  name: z.string().nullable(),
  attributes: variantAttributes.nullable(),
  weightGrams: z.number().int().nullable(),
  isArchived: z.boolean(),
  archivedAt: z.string().nullable(),
  createdAt: z.string(),
});
export type ProductVariant = z.infer<typeof productVariant>;

/**
 * Cartesian generator input: one axis per attribute. Two axes of two values
 * each produce four variants.
 */
export const generateVariantsBody = z.object({
  axes: z
    .array(
      z.object({
        name: z.string().trim().min(1).max(60),
        values: z.array(z.string().trim().min(1).max(80)).min(1).max(50),
      }),
    )
    .min(1)
    .max(4),
  /** Return the combinations without writing anything. */
  dryRun: z.boolean().default(false),
});
export type GenerateVariantsBody = z.infer<typeof generateVariantsBody>;

export const generateVariantsResult = z.object({
  created: z.array(productVariant),
  skipped: z.array(z.object({ attributes: variantAttributes, reason: z.string() })),
  total: z.number().int(),
});
export type GenerateVariantsResult = z.infer<typeof generateVariantsResult>;

/* ---------------------------------------------------------------- products */

export const createProductBody = z.object({
  name: z.string().trim().min(1).max(250),
  skuPrefix: skuPrefix.optional(),
  categoryId: z.number().int().positive().nullable().default(null),
  description: z.string().trim().max(2000).nullish(),
  brand: z.string().trim().max(120).nullish(),
  /** Omit entirely and a single default variant is created. */
  variants: z.array(variantInput).max(200).optional(),
});
export type CreateProductBody = z.infer<typeof createProductBody>;

export const updateProductBody = z
  .object({
    name: z.string().trim().min(1).max(250).optional(),
    skuPrefix: skuPrefix.optional(),
    categoryId: z.number().int().positive().nullable().optional(),
    description: z.string().trim().max(2000).nullish(),
    brand: z.string().trim().max(120).nullish(),
  })
  .refine((v) => Object.keys(v).length > 0, 'no fields to update');
export type UpdateProductBody = z.infer<typeof updateProductBody>;

export const product = z.object({
  id: z.number().int(),
  categoryId: z.number().int().nullable(),
  skuPrefix: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  brand: z.string().nullable(),
  isArchived: z.boolean(),
  archivedAt: z.string().nullable(),
  createdAt: z.string(),
});
export type Product = z.infer<typeof product>;

export const productListItem = product.extend({
  categoryName: z.string().nullable(),
  variantCount: z.number().int(),
  activeVariantCount: z.number().int(),
});
export type ProductListItem = z.infer<typeof productListItem>;

export const productDetail = product.extend({
  categoryName: z.string().nullable(),
  variants: z.array(productVariant),
});
export type ProductDetail = z.infer<typeof productDetail>;

export const productQuery = paginationQuery.merge(archiveFilter).extend({
  search: z.string().trim().min(1).max(120).optional(),
  categoryId: z.coerce.number().int().positive().optional(),
  /** Include every category beneath categoryId, not just direct members. */
  includeSubcategories: z
    .union([z.boolean(), z.enum(['true', 'false'])])
    .default(false)
    .transform((v) => v === true || v === 'true'),
  brand: z.string().trim().min(1).max(120).optional(),
});
export type ProductQuery = z.infer<typeof productQuery>;

/* ------------------------------------------------------------ barcode scan */

export const barcodeSearchQuery = z.object({
  code: z.string().trim().min(1).max(64),
  /**
   * Scanning defaults to including archived variants: a scanner pointed at an
   * old label should still resolve, it just comes back flagged as archived.
   */
  includeArchived: z
    .union([z.boolean(), z.enum(['true', 'false'])])
    .default(true)
    .transform((v) => v === true || v === 'true'),
});
export type BarcodeSearchQuery = z.infer<typeof barcodeSearchQuery>;

export const barcodeMatchField = z.enum(['sku', 'barcode', 'gtin']);
export type BarcodeMatchField = z.infer<typeof barcodeMatchField>;

export const barcodeSearchResult = z.object({
  matchedOn: barcodeMatchField,
  variant: productVariant,
  product: product,
});
export type BarcodeSearchResult = z.infer<typeof barcodeSearchResult>;

/* --------------------------------------------------------- variant search */

/**
 * A flat, searchable list of variants across every product — the picker order
 * entry and stock forms need, where `/products/:id/variants` would mean knowing
 * the product first.
 *
 * `warehouseId` and `platformId` enrich each row with what the person keying an
 * order actually needs to see: how many they can sell, and what this platform
 * lists it at. Both are optional and both are permission-gated on the server.
 */
export const variantSearchQuery = paginationQuery.merge(archiveFilter).extend({
  search: z.string().trim().min(1).max(120).optional(),
  productId: z.coerce.number().int().positive().optional(),
  categoryId: z.coerce.number().int().positive().optional(),
  /** Include on-hand and available in this warehouse. Needs stock:read. */
  warehouseId: z.coerce.number().int().positive().optional(),
  /** Include this platform's listing and price. Needs listing:read. */
  platformId: z.coerce.number().int().positive().optional(),
});
export type VariantSearchQuery = z.infer<typeof variantSearchQuery>;

export const variantSearchRow = z.object({
  id: z.number().int(),
  sku: z.string(),
  name: z.string().nullable(),
  barcode: z.string().nullable(),
  attributes: variantAttributes.nullable(),
  productId: z.number().int(),
  productName: z.string(),
  categoryName: z.string().nullable(),
  isArchived: z.boolean(),
  /** Null when no warehouseId was asked for, or the caller lacks stock:read. */
  onHand: z.number().int().nullable(),
  reserved: z.number().int().nullable(),
  available: z.number().int().nullable(),
  /** Null when no platformId was asked for, or the caller lacks listing:read. */
  listingId: z.number().int().nullable(),
  listingPrice: moneyString.nullable(),
  listingCurrency: z.string().nullable(),
});
export type VariantSearchRow = z.infer<typeof variantSearchRow>;

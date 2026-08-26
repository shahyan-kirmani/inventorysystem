import type {
  ImportProductsBody,
  ImportRowIssue,
  ProductImportResult,
  VariantAttributes,
} from '@inventory/shared';
import { barcode as barcodeSchema, gtin as gtinSchema, sku as skuSchema } from '@inventory/shared';
import { db, type Tx } from '../../db/client';
import { withAudit, type AuditContext } from '../../lib/audit';
import { normaliseHeader, normaliseRow, parseCsv } from '../../lib/csv';
import { ValidationError } from '../../lib/errors';
import { deriveSkuPrefix } from './sku';
import { asConflict, buildVariantRow, slugify, uniqueSkuPrefix } from './service';
import * as repo from './repo';

/**
 * Bulk product import.
 *
 * One CSV row is one variant. Rows sharing a `product_name` land on the same
 * product, which is created once if it does not already exist.
 *
 * The whole file is applied inside a single transaction and rolled back if any
 * row fails, so a bad line never leaves a half-built catalogue behind. A dry run
 * takes the identical path and rolls back unconditionally — the counts it
 * reports are therefore what a real run would do, not an estimate.
 */

export const PRODUCT_IMPORT_COLUMNS = [
  'product_name',
  'sku',
  'variant_name',
  'category',
  'brand',
  'barcode',
  'gtin',
  'attributes',
  'weight_grams',
  'sku_prefix',
  'description',
] as const;

/** A ready-to-fill file for the upload screen. */
export const PRODUCT_IMPORT_TEMPLATE = `${PRODUCT_IMPORT_COLUMNS.join(',')}\r
Merino Wool Socks,,Red / Large,Socks,Northern Mills,5012345678900,,Colour=Red|Size=L,80,SOCKS,Warm winter socks\r
Merino Wool Socks,,Blue / Large,Socks,Northern Mills,5012345678917,,Colour=Blue|Size=L,80,SOCKS,\r
`;

/** Thrown to unwind the transaction once the outcome is known. */
class Rollback extends Error {
  constructor(readonly result: ProductImportResult) {
    super('import rolled back');
  }
}

interface ParsedRow {
  rowNumber: number;
  productName: string;
  skuPrefix?: string;
  categoryName?: string;
  brand?: string;
  description?: string;
  sku?: string;
  variantName?: string;
  barcode?: string;
  gtin?: string;
  attributes: VariantAttributes;
  weightGrams?: number;
}

/** `Colour=Red|Size=L` → `{ Colour: 'Red', Size: 'L' }`. */
function parseAttributes(value: string, rowNumber: number, errors: ImportRowIssue[]): VariantAttributes {
  if (value === '') return {};

  const attributes: VariantAttributes = {};
  for (const pair of value.split('|')) {
    const separator = pair.indexOf('=');
    if (separator <= 0) {
      errors.push({
        rowNumber,
        column: 'attributes',
        message: `"${pair.trim()}" is not name=value`,
      });
      continue;
    }
    const name = pair.slice(0, separator).trim();
    const attributeValue = pair.slice(separator + 1).trim();
    if (name === '' || attributeValue === '') {
      errors.push({ rowNumber, column: 'attributes', message: `"${pair.trim()}" has an empty side` });
      continue;
    }
    attributes[name] = attributeValue;
  }
  return attributes;
}

function optional(row: Record<string, string>, column: string): string | undefined {
  const value = row[column];
  return value === undefined || value === '' ? undefined : value;
}

/** Field-level validation. Anything pushed to `errors` aborts the whole file. */
function readRow(
  raw: Record<string, string>,
  rowNumber: number,
  errors: ImportRowIssue[],
): ParsedRow | null {
  const row = normaliseRow(raw);
  const before = errors.length;

  const productName = optional(row, 'product_name');
  if (!productName) {
    errors.push({ rowNumber, column: 'product_name', message: 'is required' });
  } else if (productName.length > 250) {
    errors.push({ rowNumber, column: 'product_name', message: 'is longer than 250 characters' });
  }

  const sku = optional(row, 'sku');
  if (sku && !skuSchema.safeParse(sku).success) {
    errors.push({ rowNumber, column: 'sku', message: `"${sku}" is not a valid SKU` });
  }

  const barcode = optional(row, 'barcode');
  if (barcode && !barcodeSchema.safeParse(barcode).success) {
    errors.push({ rowNumber, column: 'barcode', message: `"${barcode}" is not a valid barcode` });
  }

  const gtin = optional(row, 'gtin');
  if (gtin && !gtinSchema.safeParse(gtin).success) {
    errors.push({ rowNumber, column: 'gtin', message: `"${gtin}" must be 8, 12, 13 or 14 digits` });
  }

  const weightText = optional(row, 'weight_grams');
  let weightGrams: number | undefined;
  if (weightText !== undefined) {
    const parsed = Number(weightText);
    if (!Number.isInteger(parsed) || parsed < 0) {
      errors.push({
        rowNumber,
        column: 'weight_grams',
        message: `"${weightText}" is not a whole number of grams`,
      });
    } else {
      weightGrams = parsed;
    }
  }

  const attributes = parseAttributes(optional(row, 'attributes') ?? '', rowNumber, errors);

  if (errors.length !== before) return null;

  return {
    rowNumber,
    productName: productName!,
    skuPrefix: optional(row, 'sku_prefix'),
    categoryName: optional(row, 'category'),
    brand: optional(row, 'brand'),
    description: optional(row, 'description'),
    sku: sku?.toUpperCase(),
    variantName: optional(row, 'variant_name'),
    barcode,
    gtin,
    attributes,
    weightGrams,
  };
}

/** Finds a top-level category by name, creating it only when asked to. */
async function resolveCategory(
  tx: Tx,
  name: string,
  createMissing: boolean,
  cache: Map<string, number>,
  created: { count: number },
): Promise<number | null> {
  const key = name.toLowerCase();
  const cached = cache.get(key);
  if (cached !== undefined) return cached;

  const slug = slugify(name);
  const existing = await repo.findCategoryBySlug(null, slug, tx);

  if (existing) {
    if (existing.isArchived) {
      throw new ValidationError(`Category "${name}" is archived`, { category: name });
    }
    cache.set(key, existing.id);
    return existing.id;
  }

  if (!createMissing) return null;

  const id = await repo.insertCategory(
    { parentId: null, name, slug, path: '/', depth: 0, sortOrder: 0 },
    tx,
  );
  created.count += 1;
  cache.set(key, id);
  return id;
}

export async function importProducts(
  input: ImportProductsBody,
  ctx: AuditContext,
): Promise<ProductImportResult> {
  const parsed = parseCsv(input.csv);

  if (!parsed.headers.some((header) => normaliseHeader(header) === 'product_name')) {
    throw new ValidationError('This file has no product_name column', {
      headers: parsed.headers,
      expected: PRODUCT_IMPORT_COLUMNS,
    });
  }
  if (parsed.rows.length === 0) {
    throw new ValidationError('This file has a header but no rows');
  }

  const errors: ImportRowIssue[] = [];
  const skipped: ImportRowIssue[] = [];

  // Row numbers count the header as line 1.
  const rows = parsed.rows
    .map((raw, index) => readRow(raw, index + 2, errors))
    .filter((row): row is ParsedRow => row !== null);

  const result: ProductImportResult = {
    dryRun: input.dryRun,
    committed: false,
    rowsParsed: parsed.rows.length,
    productsCreated: 0,
    variantsCreated: 0,
    variantsUpdated: 0,
    categoriesCreated: 0,
    skipped,
    errors,
  };

  // Rows that failed field validation are already out of `rows`, but the pass
  // below still runs for the rest: a file with a bad number AND an unknown
  // category must report both at once, or the operator fixes one, re-uploads,
  // and discovers the next. Everything is rolled back either way.

  try {
    await db.transaction(async (tx) =>
      withAudit(
        tx,
        {
          entityType: 'product_import',
          action: 'execute',
          entityId: null,
          after: {
            rowsParsed: result.rowsParsed,
            onExisting: input.onExisting,
            dryRun: input.dryRun,
          },
          context: ctx,
        },
        async (t) => {
          const categoryCache = new Map<string, number>();
          const categoriesCreated = { count: 0 };
          /** product_name (lowercased) → id, so one file writes one product. */
          const productCache = new Map<string, { id: number; skuPrefix: string }>();

          for (const row of rows) {
            const productKey = row.productName.toLowerCase();

            let categoryId: number | null = null;
            if (row.categoryName) {
              categoryId = await resolveCategory(
                t,
                row.categoryName,
                input.createMissingCategories,
                categoryCache,
                categoriesCreated,
              );
              if (categoryId === null) {
                errors.push({
                  rowNumber: row.rowNumber,
                  column: 'category',
                  message: `category "${row.categoryName}" does not exist — create it first, or set createMissingCategories`,
                });
                continue;
              }
            }

            let product = productCache.get(productKey);

            if (!product) {
              const existing = await repo.findProductByName(row.productName, t);

              if (existing) {
                if (existing.isArchived) {
                  errors.push({
                    rowNumber: row.rowNumber,
                    column: 'product_name',
                    message: `product "${row.productName}" is archived — unarchive it first`,
                  });
                  continue;
                }
                product = { id: existing.id, skuPrefix: existing.skuPrefix };
              } else {
                const skuPrefix =
                  row.skuPrefix ??
                  (await uniqueSkuPrefix(deriveSkuPrefix(row.productName), t));

                const productId = await repo.insertProduct(
                  {
                    name: row.productName,
                    skuPrefix,
                    categoryId,
                    description: row.description ?? null,
                    brand: row.brand ?? null,
                  },
                  t,
                );
                result.productsCreated += 1;
                product = { id: productId, skuPrefix };
              }

              productCache.set(productKey, product);
            }

            // An explicit SKU may already belong to a variant anywhere in the
            // catalogue, which is what onExisting decides.
            if (row.sku) {
              const existingVariant = await repo.findVariantBySku(row.sku, t);
              if (existingVariant) {
                if (input.onExisting === 'skip') {
                  skipped.push({
                    rowNumber: row.rowNumber,
                    column: 'sku',
                    message: `SKU ${row.sku} already exists`,
                  });
                  continue;
                }

                await repo.updateVariant(
                  existingVariant.id,
                  {
                    barcode: row.barcode ?? existingVariant.barcode,
                    gtin: row.gtin ?? existingVariant.gtin,
                    name: row.variantName ?? existingVariant.name,
                    weightGrams: row.weightGrams ?? existingVariant.weightGrams,
                  },
                  t,
                );
                result.variantsUpdated += 1;
                continue;
              }
            }

            await repo.insertVariant(
              buildVariantRow(product.id, product.skuPrefix, {
                sku: row.sku,
                barcode: row.barcode ?? null,
                gtin: row.gtin ?? null,
                name: row.variantName ?? null,
                attributes: row.attributes,
                weightGrams: row.weightGrams ?? null,
              }),
              t,
            );
            result.variantsCreated += 1;
          }

          result.categoriesCreated = categoriesCreated.count;

          // Either outcome unwinds the transaction: a dry run by design, an
          // error because the file is all-or-nothing.
          if (input.dryRun || errors.length > 0) throw new Rollback(result);

          result.committed = true;
          return result;
        },
      ),
    );
  } catch (err) {
    if (err instanceof Rollback) return byLine(err.result);
    return asConflict(err, 'A row in this file conflicts with the existing catalogue');
  }

  return byLine(result);
}

/**
 * Errors are collected in two passes — field validation, then the pass that
 * needs the database — so they are sorted back into file order before the
 * operator sees them.
 */
function byLine(result: ProductImportResult): ProductImportResult {
  result.errors.sort((a, b) => a.rowNumber - b.rowNumber);
  result.skipped.sort((a, b) => a.rowNumber - b.rowNumber);
  return result;
}

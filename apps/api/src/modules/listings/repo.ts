import { and, asc, count, desc, eq, inArray, like, or } from 'drizzle-orm';
import { db, type DbOrTx } from '../../db/client';
import {
  listings,
  platforms,
  productVariants,
  products,
} from '../../db/schema/index';
import { combine } from '../catalog/repo';

/** Queries only. No business rules. */

/* ---------------------------------------------------------------- platforms */

export async function listPlatforms(includeArchived: boolean, tx: DbOrTx = db) {
  return tx
    .select()
    .from(platforms)
    .where(includeArchived ? undefined : eq(platforms.isArchived, false))
    .orderBy(asc(platforms.sortOrder), asc(platforms.code));
}

export async function findPlatformById(id: number, tx: DbOrTx = db) {
  const rows = await tx.select().from(platforms).where(eq(platforms.id, id)).limit(1);
  return rows[0] ?? null;
}

export async function insertPlatform(
  values: typeof platforms.$inferInsert,
  tx: DbOrTx = db,
): Promise<number> {
  const [res] = await tx.insert(platforms).values(values);
  return res.insertId;
}

export async function updatePlatform(
  id: number,
  values: Partial<typeof platforms.$inferInsert>,
  tx: DbOrTx = db,
) {
  await tx.update(platforms).set(values).where(eq(platforms.id, id));
}

export async function countListingsOnPlatform(
  platformId: number,
  tx: DbOrTx = db,
): Promise<number> {
  const rows = await tx
    .select({ value: count() })
    .from(listings)
    .where(and(eq(listings.platformId, platformId), eq(listings.status, 'active')));
  return rows[0]?.value ?? 0;
}

/* ----------------------------------------------------------------- listings */

/** The select shape every listing read shares. */
const listingColumns = {
  id: listings.id,
  variantId: listings.variantId,
  sku: productVariants.sku,
  productId: products.id,
  productName: products.name,
  platformId: listings.platformId,
  platformCode: platforms.code,
  platformName: platforms.name,
  externalListingId: listings.externalListingId,
  platformSku: listings.platformSku,
  title: listings.title,
  price: listings.price,
  currency: listings.currency,
  status: listings.status,
  url: listings.url,
  listedAt: listings.listedAt,
  endedAt: listings.endedAt,
  notes: listings.notes,
  createdAt: listings.createdAt,
} as const;

function listingSelect(tx: DbOrTx) {
  return tx
    .select(listingColumns)
    .from(listings)
    .innerJoin(productVariants, eq(productVariants.id, listings.variantId))
    .innerJoin(products, eq(products.id, productVariants.productId))
    .innerJoin(platforms, eq(platforms.id, listings.platformId));
}

export async function findListingById(id: number, tx: DbOrTx = db) {
  const rows = await listingSelect(tx).where(eq(listings.id, id)).limit(1);
  return rows[0] ?? null;
}

export async function findListingRow(id: number, tx: DbOrTx = db) {
  const rows = await tx.select().from(listings).where(eq(listings.id, id)).limit(1);
  return rows[0] ?? null;
}

export async function listListingsForVariant(variantId: number, tx: DbOrTx = db) {
  return listingSelect(tx)
    .where(eq(listings.variantId, variantId))
    .orderBy(asc(platforms.sortOrder), asc(platforms.code));
}

export interface ListingFilters {
  variantId?: number;
  productId?: number;
  platformId?: number;
  status?: string;
  search?: string;
  page: number;
  pageSize: number;
  order: 'asc' | 'desc';
}

export async function listListings(filters: ListingFilters, tx: DbOrTx = db) {
  const where = combine([
    filters.variantId ? eq(listings.variantId, filters.variantId) : undefined,
    filters.productId ? eq(productVariants.productId, filters.productId) : undefined,
    filters.platformId ? eq(listings.platformId, filters.platformId) : undefined,
    filters.status ? eq(listings.status, filters.status as 'draft') : undefined,
    filters.search
      ? or(
          like(productVariants.sku, `%${filters.search}%`),
          like(products.name, `%${filters.search}%`),
          like(listings.platformSku, `%${filters.search}%`),
          like(listings.externalListingId, `%${filters.search}%`),
        )
      : undefined,
  ]);

  const direction = filters.order === 'asc' ? asc : desc;

  const rows = await listingSelect(tx)
    .where(where)
    .orderBy(direction(listings.id))
    .limit(filters.pageSize)
    .offset((filters.page - 1) * filters.pageSize);

  const totals = await tx
    .select({ value: count() })
    .from(listings)
    .innerJoin(productVariants, eq(productVariants.id, listings.variantId))
    .innerJoin(products, eq(products.id, productVariants.productId))
    .where(where);

  return { rows, total: totals[0]?.value ?? 0 };
}

export async function insertListing(
  values: typeof listings.$inferInsert,
  tx: DbOrTx = db,
): Promise<number> {
  const [res] = await tx.insert(listings).values(values);
  return res.insertId;
}

export async function updateListing(
  id: number,
  values: Partial<typeof listings.$inferInsert>,
  tx: DbOrTx = db,
) {
  await tx.update(listings).set(values).where(eq(listings.id, id));
}

/** The listings a bulk price update will touch, resolved from its selector. */
export async function selectListingsForBulk(
  selector: { listingIds?: number[]; platformId?: number; status?: string },
  tx: DbOrTx = db,
) {
  return listingSelect(tx)
    .where(
      combine([
        selector.listingIds && selector.listingIds.length > 0
          ? inArray(listings.id, selector.listingIds)
          : undefined,
        selector.platformId ? eq(listings.platformId, selector.platformId) : undefined,
        selector.status ? eq(listings.status, selector.status as 'draft') : undefined,
      ]),
    )
    .orderBy(asc(listings.id));
}

/** Listings for a page of variants on one platform, in a single query. */
export async function listListingsForVariants(
  variantIds: readonly number[],
  platformId: number,
  tx: DbOrTx = db,
) {
  if (variantIds.length === 0) return [];
  return tx
    .select({
      id: listings.id,
      variantId: listings.variantId,
      price: listings.price,
      currency: listings.currency,
      status: listings.status,
    })
    .from(listings)
    .where(
      and(inArray(listings.variantId, [...variantIds]), eq(listings.platformId, platformId)),
    );
}

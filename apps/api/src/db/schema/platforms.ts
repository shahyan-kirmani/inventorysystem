import {
  boolean,
  index,
  int,
  mysqlEnum,
  mysqlTable,
  smallint,
  timestamp,
  uniqueIndex,
  varchar,
} from 'drizzle-orm/mysql-core';
import { relations } from 'drizzle-orm';
import { createdAt, money, updatedAt } from './columns';
import { productVariants } from './catalog';

/** Where stock is sold. Fee rules attach to these in phase 8. */
export const PLATFORM_KINDS = ['marketplace', 'website', 'wholesale', 'retail'] as const;

/** draft → active ⇄ paused → ended. `ended` is terminal. */
export const LISTING_STATUSES = ['draft', 'active', 'paused', 'ended'] as const;

export const platforms = mysqlTable(
  'platforms',
  {
    id: int('id').autoincrement().primaryKey(),
    code: varchar('code', { length: 32 }).notNull(),
    name: varchar('name', { length: 120 }).notNull(),
    kind: mysqlEnum('kind', PLATFORM_KINDS).notNull().default('marketplace'),
    /** Prices on this platform are quoted in this currency. */
    currency: varchar('currency', { length: 3 }).notNull().default('GBP'),
    /** Where an external listing id resolves to, e.g. https://www.ebay.co.uk/itm/{id}. */
    listingUrlTemplate: varchar('listing_url_template', { length: 500 }),
    sortOrder: smallint('sort_order').notNull().default(0),
    isArchived: boolean('is_archived').notNull().default(false),
    archivedAt: timestamp('archived_at', { mode: 'string', fsp: 3 }),
    notes: varchar('notes', { length: 1000 }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('platforms_code_uq').on(t.code),
    index('platforms_archived_idx').on(t.isArchived),
  ],
);

/**
 * One variant offered on one platform at one price.
 *
 * `external_listing_id` and `platform_sku` are both nullable — a draft listing
 * exists before the marketplace has assigned anything. MySQL permits duplicate
 * NULLs in a unique index, which is exactly the behaviour wanted here: many
 * drafts may sit unidentified, but once a value is set it must be unique on
 * that platform.
 *
 * A variant may legitimately hold several listings on one platform (different
 * bundles or conditions), so there is deliberately no unique on
 * (platform_id, variant_id).
 */
export const listings = mysqlTable(
  'listings',
  {
    id: int('id').autoincrement().primaryKey(),
    variantId: int('variant_id')
      .notNull()
      .references(() => productVariants.id, { onDelete: 'restrict' }),
    platformId: int('platform_id')
      .notNull()
      .references(() => platforms.id, { onDelete: 'restrict' }),
    externalListingId: varchar('external_listing_id', { length: 100 }),
    platformSku: varchar('platform_sku', { length: 100 }),
    title: varchar('title', { length: 300 }),
    price: money('price').notNull(),
    currency: varchar('currency', { length: 3 }).notNull().default('GBP'),
    status: mysqlEnum('status', LISTING_STATUSES).notNull().default('draft'),
    url: varchar('url', { length: 1000 }),
    listedAt: timestamp('listed_at', { mode: 'string', fsp: 3 }),
    endedAt: timestamp('ended_at', { mode: 'string', fsp: 3 }),
    notes: varchar('notes', { length: 1000 }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('listings_platform_external_uq').on(t.platformId, t.externalListingId),
    uniqueIndex('listings_platform_sku_uq').on(t.platformId, t.platformSku),
    index('listings_variant_idx').on(t.variantId),
    index('listings_platform_idx').on(t.platformId),
    index('listings_status_idx').on(t.status),
  ],
);

export const platformsRelations = relations(platforms, ({ many }) => ({
  listings: many(listings),
}));

export const listingsRelations = relations(listings, ({ one }) => ({
  variant: one(productVariants, {
    fields: [listings.variantId],
    references: [productVariants.id],
  }),
  platform: one(platforms, { fields: [listings.platformId], references: [platforms.id] }),
}));

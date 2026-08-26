import { z } from 'zod';
import { moneyString, paginationQuery } from './common';

export const PLATFORM_KINDS = ['marketplace', 'website', 'wholesale', 'retail'] as const;
export const LISTING_STATUSES = ['draft', 'active', 'paused', 'ended'] as const;

export const platformKind = z.enum(PLATFORM_KINDS);
export type PlatformKind = z.infer<typeof platformKind>;

export const listingStatus = z.enum(LISTING_STATUSES);
export type ListingStatus = z.infer<typeof listingStatus>;

export const PLATFORM_KIND_LABELS: Record<PlatformKind, string> = {
  marketplace: 'Marketplace',
  website: 'Website',
  wholesale: 'Wholesale',
  retail: 'Retail',
};

export const LISTING_STATUS_LABELS: Record<ListingStatus, string> = {
  draft: 'Draft',
  active: 'Active',
  paused: 'Paused',
  ended: 'Ended',
};

/** `ended` is terminal; a finished listing is replaced, not revived. */
export const LISTING_TRANSITIONS: Record<ListingStatus, readonly ListingStatus[]> = {
  draft: ['active', 'ended'],
  active: ['paused', 'ended'],
  paused: ['active', 'ended'],
  ended: [],
};

/* ---------------------------------------------------------------- platforms */

export const createPlatformBody = z.object({
  code: z
    .string()
    .trim()
    .min(2)
    .max(32)
    .regex(/^[A-Z0-9_-]+$/, 'uppercase letters, digits, hyphens and underscores'),
  name: z.string().trim().min(1).max(120),
  kind: platformKind.default('marketplace'),
  currency: z.string().trim().length(3).toUpperCase().default('GBP'),
  listingUrlTemplate: z.string().trim().max(500).nullish(),
  sortOrder: z.number().int().min(-32768).max(32767).default(0),
  notes: z.string().trim().max(1000).nullish(),
});
export type CreatePlatformBody = z.infer<typeof createPlatformBody>;

export const updatePlatformBody = createPlatformBody
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'no fields to update');
export type UpdatePlatformBody = z.infer<typeof updatePlatformBody>;

export const platform = z.object({
  id: z.number().int(),
  code: z.string(),
  name: z.string(),
  kind: platformKind,
  currency: z.string(),
  listingUrlTemplate: z.string().nullable(),
  sortOrder: z.number().int(),
  isArchived: z.boolean(),
  notes: z.string().nullable(),
  createdAt: z.string(),
});
export type Platform = z.infer<typeof platform>;

export const platformQuery = z.object({
  includeArchived: z
    .union([z.boolean(), z.enum(['true', 'false'])])
    .default(false)
    .transform((v) => v === true || v === 'true'),
});
export type PlatformQuery = z.infer<typeof platformQuery>;

/* ----------------------------------------------------------------- listings */

export const createListingBody = z.object({
  variantId: z.number().int().positive(),
  platformId: z.number().int().positive(),
  externalListingId: z.string().trim().min(1).max(100).nullish(),
  platformSku: z.string().trim().min(1).max(100).nullish(),
  title: z.string().trim().max(300).nullish(),
  price: moneyString,
  /** Defaults to the platform's currency. */
  currency: z.string().trim().length(3).toUpperCase().optional(),
  status: listingStatus.default('draft'),
  url: z.string().trim().url().max(1000).nullish(),
  notes: z.string().trim().max(1000).nullish(),
});
export type CreateListingBody = z.infer<typeof createListingBody>;

export const updateListingBody = z
  .object({
    externalListingId: z.string().trim().min(1).max(100).nullish(),
    platformSku: z.string().trim().min(1).max(100).nullish(),
    title: z.string().trim().max(300).nullish(),
    price: moneyString.optional(),
    currency: z.string().trim().length(3).toUpperCase().optional(),
    status: listingStatus.optional(),
    url: z.string().trim().url().max(1000).nullish(),
    notes: z.string().trim().max(1000).nullish(),
  })
  .refine((v) => Object.keys(v).length > 0, 'no fields to update');
export type UpdateListingBody = z.infer<typeof updateListingBody>;

export const listing = z.object({
  id: z.number().int(),
  variantId: z.number().int(),
  sku: z.string(),
  productId: z.number().int(),
  productName: z.string(),
  platformId: z.number().int(),
  platformCode: z.string(),
  platformName: z.string(),
  externalListingId: z.string().nullable(),
  platformSku: z.string().nullable(),
  title: z.string().nullable(),
  price: moneyString,
  currency: z.string(),
  status: listingStatus,
  url: z.string().nullable(),
  listedAt: z.string().nullable(),
  endedAt: z.string().nullable(),
  notes: z.string().nullable(),
  createdAt: z.string(),
});
export type Listing = z.infer<typeof listing>;

export const listingQuery = paginationQuery.extend({
  variantId: z.coerce.number().int().positive().optional(),
  productId: z.coerce.number().int().positive().optional(),
  platformId: z.coerce.number().int().positive().optional(),
  status: listingStatus.optional(),
  search: z.string().trim().min(1).max(120).optional(),
});
export type ListingQuery = z.infer<typeof listingQuery>;

/* ------------------------------------------------------------ bulk pricing */

/**
 * Either set every selected listing to `price`, or shift each by `adjustPercent`
 * / `adjustAmount` from its current price. Exactly one mode must be supplied.
 */
export const bulkPriceUpdateBody = z
  .object({
    listingIds: z.array(z.number().int().positive()).min(1).max(1000).optional(),
    /** Alternative to listingIds: every listing on this platform. */
    platformId: z.number().int().positive().optional(),
    /** Narrows a platformId selection to one status. */
    status: listingStatus.optional(),

    price: moneyString.optional(),
    adjustPercent: z.number().min(-100).max(1000).optional(),
    adjustAmount: moneyString.optional(),

    /** Never price below this after an adjustment. */
    minPrice: moneyString.optional(),
    /** Preview the result without writing. */
    dryRun: z.boolean().default(false),
  })
  .refine(
    (v) => v.listingIds !== undefined || v.platformId !== undefined,
    'supply listingIds or a platformId',
  )
  .refine(
    (v) =>
      [v.price, v.adjustPercent, v.adjustAmount].filter((x) => x !== undefined).length === 1,
    'supply exactly one of price, adjustPercent or adjustAmount',
  );
export type BulkPriceUpdateBody = z.infer<typeof bulkPriceUpdateBody>;

export const bulkPriceUpdateResult = z.object({
  updated: z.number().int(),
  dryRun: z.boolean(),
  changes: z.array(
    z.object({
      listingId: z.number().int(),
      sku: z.string(),
      platformCode: z.string(),
      oldPrice: moneyString,
      newPrice: moneyString,
      /** Set when the new price was raised to respect minPrice. */
      clampedToMinimum: z.boolean(),
    }),
  ),
});
export type BulkPriceUpdateResult = z.infer<typeof bulkPriceUpdateResult>;

/* ------------------------------------------------------- the channel matrix */

/**
 * One row per platform a variant is listed on, with the margin that price earns
 * against landed cost.
 *
 * IMPORTANT: this margin is BEFORE platform fees. Fee rules arrive in phase 8;
 * until then a marketplace price and a website price at the same margin here are
 * not equally profitable in reality. The field names say so.
 */
export const channelMatrixRow = z.object({
  listingId: z.number().int(),
  platformId: z.number().int(),
  platformCode: z.string(),
  platformName: z.string(),
  status: listingStatus,
  externalListingId: z.string().nullable(),
  platformSku: z.string().nullable(),
  url: z.string().nullable(),
  price: moneyString,
  currency: z.string(),
  /** price - landedUnitCost. Null when no cost build-up covers the variant. */
  marginBeforeFees: moneyString.nullable(),
  /** marginBeforeFees / price, as a percentage of the selling price. */
  marginPercentBeforeFees: z.string().nullable(),
  /** marginBeforeFees / landedUnitCost, as a percentage of cost. */
  markupPercent: z.string().nullable(),
  /**
   * True when the listing currency differs from the cost currency, which makes
   * the margin meaningless until conversion exists. The margin is suppressed.
   */
  currencyMismatch: z.boolean(),
});
export type ChannelMatrixRow = z.infer<typeof channelMatrixRow>;

export const channelMatrix = z.object({
  variantId: z.number().int(),
  sku: z.string(),
  productName: z.string(),
  /** The planning cost every margin here is measured against. */
  landedUnitCost: moneyString.nullable(),
  landedCostCurrency: z.string().nullable(),
  /** What the stock actually cost, for reference. Not used in the margin. */
  weightedAverageUnitCost: moneyString.nullable(),
  rows: z.array(channelMatrixRow),
});
export type ChannelMatrix = z.infer<typeof channelMatrix>;

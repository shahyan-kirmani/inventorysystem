import { z } from 'zod';
import { moneyString, paginationQuery } from './common';
import { isoDate } from './costing';

export const FEE_SCOPES = ['platform', 'category', 'product', 'variant', 'listing'] as const;
export const FEE_BASES = [
  'order_gross',
  'item_price',
  'shipping',
  'settlement',
  'flat',
] as const;
export const FEE_METHODS = ['percentage', 'fixed', 'tiered'] as const;

export const feeScope = z.enum(FEE_SCOPES);
export type FeeScope = z.infer<typeof feeScope>;

export const feeBasis = z.enum(FEE_BASES);
export type FeeBasis = z.infer<typeof feeBasis>;

export const feeMethod = z.enum(FEE_METHODS);
export type FeeMethod = z.infer<typeof feeMethod>;

/** Higher beats lower when two rules of one fee type both match. */
export const FEE_SCOPE_RANK: Record<FeeScope, number> = {
  platform: 1,
  category: 2,
  product: 3,
  variant: 4,
  listing: 5,
};

export const FEE_SCOPE_LABELS: Record<FeeScope, string> = {
  platform: 'Whole platform',
  category: 'Category',
  product: 'Product',
  variant: 'Variant',
  listing: 'Single listing',
};

export const FEE_BASIS_LABELS: Record<FeeBasis, string> = {
  order_gross: 'Order gross',
  item_price: 'Item price',
  shipping: 'Shipping charged',
  settlement: 'Remaining settlement',
  flat: 'Flat (no basis)',
};

export const FEE_METHOD_LABELS: Record<FeeMethod, string> = {
  percentage: 'Percentage',
  fixed: 'Fixed amount',
  tiered: 'Tiered bands',
};

/* --------------------------------------------------------------- fee types */

export const createFeeTypeBody = z.object({
  code: z
    .string()
    .trim()
    .min(2)
    .max(40)
    .regex(/^[A-Z0-9_]+$/, 'uppercase letters, digits and underscores'),
  name: z.string().trim().min(1).max(120),
  description: z.string().trim().max(500).nullish(),
  isDeduction: z.boolean().default(true),
  sortOrder: z.number().int().min(-32768).max(32767).default(0),
});
export type CreateFeeTypeBody = z.infer<typeof createFeeTypeBody>;

export const feeType = z.object({
  id: z.number().int(),
  code: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  isDeduction: z.boolean(),
  sortOrder: z.number().int(),
  isActive: z.boolean(),
  createdAt: z.string(),
});
export type FeeType = z.infer<typeof feeType>;

/* --------------------------------------------------------------- fee rules */

export const feeTierInput = z.object({
  minBasis: moneyString.default('0.0000'),
  maxBasis: moneyString.nullish(),
  method: z.enum(['percentage', 'fixed']),
  value: moneyString,
});
export type FeeTierInput = z.infer<typeof feeTierInput>;

export const createFeeRuleBody = z
  .object({
    feeTypeId: z.number().int().positive(),
    scope: feeScope,
    platformId: z.number().int().positive(),
    categoryId: z.number().int().positive().nullish(),
    productId: z.number().int().positive().nullish(),
    variantId: z.number().int().positive().nullish(),
    listingId: z.number().int().positive().nullish(),
    basis: feeBasis,
    method: feeMethod,
    value: moneyString.default('0.0000'),
    minAmount: moneyString.nullish(),
    maxAmount: moneyString.nullish(),
    priority: z.number().int().min(-32768).max(32767).default(0),
    effectiveFrom: isoDate,
    effectiveTo: isoDate.nullish(),
    notes: z.string().trim().max(1000).nullish(),
    tiers: z.array(feeTierInput).max(20).default([]),
  })
  .refine(
    (v) =>
      (v.scope === 'category' && v.categoryId != null) ||
      (v.scope === 'product' && v.productId != null) ||
      (v.scope === 'variant' && v.variantId != null) ||
      (v.scope === 'listing' && v.listingId != null) ||
      v.scope === 'platform',
    'the scope column matching `scope` must be supplied',
  )
  .refine(
    (v) => v.method !== 'tiered' || v.tiers.length > 0,
    'a tiered rule needs at least one tier',
  );
export type CreateFeeRuleBody = z.infer<typeof createFeeRuleBody>;

export const updateFeeRuleBody = z
  .object({
    value: moneyString.optional(),
    minAmount: moneyString.nullish(),
    maxAmount: moneyString.nullish(),
    priority: z.number().int().min(-32768).max(32767).optional(),
    effectiveFrom: isoDate.optional(),
    effectiveTo: isoDate.nullish(),
    notes: z.string().trim().max(1000).nullish(),
    tiers: z.array(feeTierInput).max(20).optional(),
  })
  .refine((v) => Object.keys(v).length > 0, 'no fields to update');
export type UpdateFeeRuleBody = z.infer<typeof updateFeeRuleBody>;

export const feeTier = z.object({
  id: z.number().int(),
  minBasis: moneyString,
  maxBasis: moneyString.nullable(),
  method: z.enum(['percentage', 'fixed']),
  value: moneyString,
});
export type FeeTier = z.infer<typeof feeTier>;

export const feeRule = z.object({
  id: z.number().int(),
  feeTypeId: z.number().int(),
  feeCode: z.string(),
  feeName: z.string(),
  isDeduction: z.boolean(),
  scope: feeScope,
  platformId: z.number().int(),
  platformCode: z.string(),
  categoryId: z.number().int().nullable(),
  productId: z.number().int().nullable(),
  variantId: z.number().int().nullable(),
  listingId: z.number().int().nullable(),
  basis: feeBasis,
  method: feeMethod,
  value: moneyString,
  minAmount: moneyString.nullable(),
  maxAmount: moneyString.nullable(),
  priority: z.number().int(),
  effectiveFrom: z.string(),
  effectiveTo: z.string().nullable(),
  notes: z.string().nullable(),
  tiers: z.array(feeTier),
});
export type FeeRule = z.infer<typeof feeRule>;

export const feeRuleQuery = paginationQuery.extend({
  platformId: z.coerce.number().int().positive().optional(),
  feeTypeId: z.coerce.number().int().positive().optional(),
  scope: feeScope.optional(),
  /** Only rules in force on this date. */
  asOf: isoDate.optional(),
});
export type FeeRuleQuery = z.infer<typeof feeRuleQuery>;

/* -------------------------------------------------------------- order fees */

export const orderFee = z.object({
  id: z.number().int(),
  feeTypeId: z.number().int(),
  feeRuleId: z.number().int().nullable(),
  feeCode: z.string(),
  feeName: z.string(),
  scope: feeScope,
  basis: feeBasis,
  method: feeMethod,
  ruleValue: moneyString,
  basisAmount: moneyString,
  amount: moneyString,
  isDeduction: z.boolean(),
  sequence: z.number().int(),
});
export type OrderFee = z.infer<typeof orderFee>;

/**
 * The payout breakdown for one order, line by line.
 *
 *   estimated_settlement = order_gross - discounts + shipping_charged - sum(fees)
 *   contribution         = settlement - cogs - direct_order_expenses
 */
export const orderPayout = z.object({
  orderId: z.number().int(),
  orderNumber: z.string(),
  currency: z.string(),
  orderGross: moneyString,
  discounts: moneyString,
  shippingCharged: moneyString,
  fees: z.array(orderFee),
  totalFees: moneyString,
  estimatedSettlement: moneyString,
  /** Snapshotted COGS of what has shipped. Null when nothing has. */
  totalCogs: moneyString,
  /** settlement - cogs. Direct order expenses arrive with settlement import. */
  estimatedContribution: moneyString,
  /** Whether fees have been computed and frozen for this order. */
  feesComputed: z.boolean(),
});
export type OrderPayout = z.infer<typeof orderPayout>;

/* ---------------------------------------------------------- what-if pricing */

export const whatIfBody = z.object({
  variantId: z.number().int().positive(),
  /** Price to test. Omit to use each platform's current listing price. */
  price: moneyString.optional(),
  qty: z.number().int().positive().default(1),
  shippingCharged: moneyString.default('0.0000'),
  /** Restrict to these platforms; otherwise every active platform. */
  platformIds: z.array(z.number().int().positive()).max(50).optional(),
  asOf: isoDate.optional(),
});
export type WhatIfBody = z.infer<typeof whatIfBody>;

export const whatIfRow = z.object({
  platformId: z.number().int(),
  platformCode: z.string(),
  platformName: z.string(),
  listingId: z.number().int().nullable(),
  price: moneyString,
  qty: z.number().int(),
  shippingCharged: moneyString,
  gross: moneyString,
  fees: z.array(orderFee),
  totalFees: moneyString,
  estimatedSettlement: moneyString,
  /** Landed cost per unit, from phase 3. Null when no build-up covers it. */
  landedUnitCost: moneyString.nullable(),
  totalCost: moneyString.nullable(),
  /** settlement - cost. The number that actually matters. */
  contribution: moneyString.nullable(),
  contributionPercent: z.string().nullable(),
});
export type WhatIfRow = z.infer<typeof whatIfRow>;

export const whatIfResult = z.object({
  variantId: z.number().int(),
  sku: z.string(),
  productName: z.string(),
  asOf: z.string(),
  rows: z.array(whatIfRow),
});
export type WhatIfResult = z.infer<typeof whatIfResult>;

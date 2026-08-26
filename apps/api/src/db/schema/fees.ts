import {
  boolean,
  date,
  index,
  int,
  mysqlEnum,
  mysqlTable,
  smallint,
  uniqueIndex,
  varchar,
} from 'drizzle-orm/mysql-core';
import { relations } from 'drizzle-orm';
import { createdAt, money, updatedAt } from './columns';
import { categories, productVariants, products } from './catalog';
import { listings, platforms } from './platforms';
import { orders } from './orders';

/**
 * How specific a rule is. When several rules of the same fee type match one
 * order line, the MOST SPECIFIC wins and the rest are discarded:
 *
 *   listing > variant > product > category > platform
 *
 * The numbers are the comparison key; higher beats lower.
 */
export const FEE_SCOPES = ['platform', 'category', 'product', 'variant', 'listing'] as const;

export const FEE_SCOPE_RANK: Record<(typeof FEE_SCOPES)[number], number> = {
  platform: 1,
  category: 2,
  product: 3,
  variant: 4,
  listing: 5,
};

/**
 * What the fee is charged on:
 *
 *   order_gross       the line's share of gross before any deduction
 *   item_price        the line total (unit price * qty, less line discount)
 *   shipping          the shipping charged to the customer
 *   settlement        whatever is left after earlier rules have been deducted
 *   flat              no basis; the value stands alone
 */
export const FEE_BASES = [
  'order_gross',
  'item_price',
  'shipping',
  'settlement',
  'flat',
] as const;

/** percentage of the basis, a fixed amount, or a banded rate. */
export const FEE_METHODS = ['percentage', 'fixed', 'tiered'] as const;

export const feeTypes = mysqlTable(
  'fee_types',
  {
    id: int('id').autoincrement().primaryKey(),
    code: varchar('code', { length: 40 }).notNull(),
    name: varchar('name', { length: 120 }).notNull(),
    description: varchar('description', { length: 500 }),
    /** Fees the marketplace deducts vs costs we incur ourselves. */
    isDeduction: boolean('is_deduction').notNull().default(true),
    sortOrder: smallint('sort_order').notNull().default(0),
    isActive: boolean('is_active').notNull().default(true),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex('fee_types_code_uq').on(t.code)],
);

/**
 * An effective-dated rule. Changing one must never alter a past order's numbers
 * (hard rule 9) — which is why computed results are frozen into `order_fees`
 * and never recomputed on read.
 *
 * Exactly one scope column is set, matching `scope`.
 */
export const feeRules = mysqlTable(
  'fee_rules',
  {
    id: int('id').autoincrement().primaryKey(),
    feeTypeId: int('fee_type_id')
      .notNull()
      .references(() => feeTypes.id, { onDelete: 'restrict' }),
    scope: mysqlEnum('scope', FEE_SCOPES).notNull(),

    platformId: int('platform_id')
      .notNull()
      .references(() => platforms.id, { onDelete: 'restrict' }),
    categoryId: int('category_id').references(() => categories.id, { onDelete: 'restrict' }),
    productId: int('product_id').references(() => products.id, { onDelete: 'restrict' }),
    variantId: int('variant_id').references(() => productVariants.id, { onDelete: 'restrict' }),
    listingId: int('listing_id').references(() => listings.id, { onDelete: 'restrict' }),

    basis: mysqlEnum('basis', FEE_BASES).notNull(),
    method: mysqlEnum('method', FEE_METHODS).notNull(),
    /** Percentage points for `percentage`, an amount for `fixed`. Unused for `tiered`. */
    value: money('value').notNull().default('0.0000'),

    minAmount: money('min_amount'),
    maxAmount: money('max_amount'),

    /** Evaluation order within a fee type. Lower runs first. */
    priority: smallint('priority').notNull().default(0),

    effectiveFrom: date('effective_from', { mode: 'string' }).notNull(),
    effectiveTo: date('effective_to', { mode: 'string' }),

    notes: varchar('notes', { length: 1000 }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('fee_rules_lookup_idx').on(t.platformId, t.effectiveFrom),
    index('fee_rules_type_idx').on(t.feeTypeId),
    index('fee_rules_scope_idx').on(t.scope),
    index('fee_rules_variant_idx').on(t.variantId),
    index('fee_rules_listing_idx').on(t.listingId),
  ],
);

/** Banded rates for a `tiered` rule: 8% up to 100, 5% above. */
export const feeRuleTiers = mysqlTable(
  'fee_rule_tiers',
  {
    id: int('id').autoincrement().primaryKey(),
    feeRuleId: int('fee_rule_id')
      .notNull()
      .references(() => feeRules.id, { onDelete: 'restrict' }),
    /** Band is [minBasis, maxBasis). A null max means "and above". */
    minBasis: money('min_basis').notNull().default('0.0000'),
    maxBasis: money('max_basis'),
    method: mysqlEnum('method', ['percentage', 'fixed']).notNull(),
    value: money('value').notNull(),
    createdAt: createdAt(),
  },
  (t) => [index('fee_rule_tiers_rule_idx').on(t.feeRuleId)],
);

/**
 * Hard rule 9: computed fees are STORED here, never recomputed on read. The rule
 * that produced each row is recorded so a past order can be explained even after
 * the rule has changed or been retired.
 */
export const orderFees = mysqlTable(
  'order_fees',
  {
    id: int('id').autoincrement().primaryKey(),
    orderId: int('order_id')
      .notNull()
      .references(() => orders.id, { onDelete: 'restrict' }),
    feeTypeId: int('fee_type_id')
      .notNull()
      .references(() => feeTypes.id, { onDelete: 'restrict' }),
    /** Nullable: the rule may be deleted or retired later; the fee stands. */
    feeRuleId: int('fee_rule_id').references(() => feeRules.id, { onDelete: 'restrict' }),

    /** Snapshotted for explainability, so history reads without joins. */
    feeCode: varchar('fee_code', { length: 40 }).notNull(),
    feeName: varchar('fee_name', { length: 120 }).notNull(),
    scope: mysqlEnum('scope', FEE_SCOPES).notNull(),
    basis: mysqlEnum('basis', FEE_BASES).notNull(),
    method: mysqlEnum('method', FEE_METHODS).notNull(),
    ruleValue: money('rule_value').notNull(),

    /** The amount the rule was applied to, and the resulting fee. */
    basisAmount: money('basis_amount').notNull(),
    amount: money('amount').notNull(),
    isDeduction: boolean('is_deduction').notNull().default(true),
    sequence: smallint('sequence').notNull().default(0),
    createdAt: createdAt(),
  },
  (t) => [
    index('order_fees_order_idx').on(t.orderId),
    index('order_fees_type_idx').on(t.feeTypeId),
    uniqueIndex('order_fees_order_type_uq').on(t.orderId, t.feeTypeId),
  ],
);

export const feeRulesRelations = relations(feeRules, ({ one, many }) => ({
  feeType: one(feeTypes, { fields: [feeRules.feeTypeId], references: [feeTypes.id] }),
  platform: one(platforms, { fields: [feeRules.platformId], references: [platforms.id] }),
  tiers: many(feeRuleTiers),
}));

export const feeRuleTiersRelations = relations(feeRuleTiers, ({ one }) => ({
  rule: one(feeRules, { fields: [feeRuleTiers.feeRuleId], references: [feeRules.id] }),
}));

export const orderFeesRelations = relations(orderFees, ({ one }) => ({
  order: one(orders, { fields: [orderFees.orderId], references: [orders.id] }),
  feeType: one(feeTypes, { fields: [orderFees.feeTypeId], references: [feeTypes.id] }),
}));

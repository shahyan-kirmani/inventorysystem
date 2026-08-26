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
import { productVariants } from './catalog';
import { suppliers } from './suppliers';

/**
 * How a cost component turns into a per-unit number:
 *
 *   per_unit             the value IS the per-unit cost (e.g. £0.40 packaging)
 *   per_order            the value covers a whole order and is divided by the
 *                        quantity (e.g. £75 freight across 500 units)
 *   percent_of_supplier  the value is a percentage of the supplier unit price
 *                        (e.g. 4% import duty)
 *
 * These three strategies are the ONLY thing the calculator knows about. A brand
 * new component type is a row in cost_component_types — no code changes.
 */
export const COST_ALLOCATIONS = ['per_unit', 'per_order', 'percent_of_supplier'] as const;

export const costComponentTypes = mysqlTable(
  'cost_component_types',
  {
    id: int('id').autoincrement().primaryKey(),
    code: varchar('code', { length: 40 }).notNull(),
    name: varchar('name', { length: 120 }).notNull(),
    description: varchar('description', { length: 500 }),
    allocation: mysqlEnum('allocation', COST_ALLOCATIONS).notNull(),
    /** Display order in the breakdown. Does not affect the arithmetic. */
    sortOrder: smallint('sort_order').notNull().default(0),
    isActive: boolean('is_active').notNull().default(true),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex('cost_component_types_code_uq').on(t.code)],
);

/**
 * One effective-dated cost build-up for a variant, optionally from a specific
 * supplier. `supplier_id` NULL means "however we source it" — the fallback used
 * when no supplier-specific build-up covers the date.
 *
 * Effective dating is half-open: [effective_from, effective_to). A NULL
 * `effective_to` means "still current". Overlap is rejected in the service —
 * MySQL cannot express an exclusion constraint.
 *
 * IMPORTANT: this is LANDED COST — what a unit is expected to cost to acquire.
 * It is a planning number and is deliberately NOT the same as
 * stock_items.avg_unit_cost, which is the moving average of what was actually
 * paid and is the only thing COGS is ever snapshotted from.
 */
export const variantCosts = mysqlTable(
  'variant_costs',
  {
    id: int('id').autoincrement().primaryKey(),
    variantId: int('variant_id')
      .notNull()
      .references(() => productVariants.id, { onDelete: 'restrict' }),
    supplierId: int('supplier_id').references(() => suppliers.id, { onDelete: 'restrict' }),
    /** The price paid to the supplier per unit — the base every line builds on. */
    supplierUnitPrice: money('supplier_unit_price').notNull(),
    currency: varchar('currency', { length: 3 }).notNull().default('GBP'),
    /** Quantity the per_order components were quoted against. */
    defaultOrderQty: int('default_order_qty').notNull().default(1),
    effectiveFrom: date('effective_from', { mode: 'string' }).notNull(),
    effectiveTo: date('effective_to', { mode: 'string' }),
    notes: varchar('notes', { length: 1000 }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('variant_costs_lookup_idx').on(t.variantId, t.supplierId, t.effectiveFrom),
    index('variant_costs_variant_idx').on(t.variantId),
    index('variant_costs_supplier_idx').on(t.supplierId),
  ],
);

/**
 * The components of one build-up. `value` is interpreted according to the
 * component type's allocation, so the same column carries pounds for per_unit
 * and per_order and a percentage for percent_of_supplier.
 */
export const variantCostLines = mysqlTable(
  'variant_cost_lines',
  {
    id: int('id').autoincrement().primaryKey(),
    variantCostId: int('variant_cost_id')
      .notNull()
      .references(() => variantCosts.id, { onDelete: 'restrict' }),
    componentTypeId: int('component_type_id')
      .notNull()
      .references(() => costComponentTypes.id, { onDelete: 'restrict' }),
    value: money('value').notNull(),
    notes: varchar('notes', { length: 500 }),
    createdAt: createdAt(),
  },
  (t) => [
    // One line per component per build-up: two "Freight" rows would be ambiguous.
    uniqueIndex('variant_cost_lines_component_uq').on(t.variantCostId, t.componentTypeId),
    index('variant_cost_lines_cost_idx').on(t.variantCostId),
  ],
);

export const variantCostsRelations = relations(variantCosts, ({ one, many }) => ({
  variant: one(productVariants, {
    fields: [variantCosts.variantId],
    references: [productVariants.id],
  }),
  supplier: one(suppliers, { fields: [variantCosts.supplierId], references: [suppliers.id] }),
  lines: many(variantCostLines),
}));

export const variantCostLinesRelations = relations(variantCostLines, ({ one }) => ({
  cost: one(variantCosts, {
    fields: [variantCostLines.variantCostId],
    references: [variantCosts.id],
  }),
  componentType: one(costComponentTypes, {
    fields: [variantCostLines.componentTypeId],
    references: [costComponentTypes.id],
  }),
}));

export const costComponentTypesRelations = relations(costComponentTypes, ({ many }) => ({
  lines: many(variantCostLines),
}));

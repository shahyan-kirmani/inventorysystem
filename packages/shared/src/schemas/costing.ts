import { z } from 'zod';
import { moneyString, paginationQuery } from './common';

export const COST_ALLOCATIONS = ['per_unit', 'per_order', 'percent_of_supplier'] as const;

export const costAllocation = z.enum(COST_ALLOCATIONS);
export type CostAllocation = z.infer<typeof costAllocation>;

/** Human-readable explanation of each strategy, shared by the API docs and the UI. */
export const ALLOCATION_LABELS: Record<CostAllocation, string> = {
  per_unit: 'Per unit',
  per_order: 'Per order (split across quantity)',
  percent_of_supplier: '% of supplier price',
};

export const ALLOCATION_HINTS: Record<CostAllocation, string> = {
  per_unit: 'Charged once for every unit, e.g. packaging at 0.40 each.',
  per_order: 'Charged once per order and divided by the quantity, e.g. 75.00 freight.',
  percent_of_supplier: 'A percentage of the supplier unit price, e.g. 4% duty.',
};

/** A date with no time component: costs are effective by day, not by instant. */
export const isoDate = z
  .string()
  .trim()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'must be YYYY-MM-DD');

/* --------------------------------------------------------- component types */

export const createCostComponentTypeBody = z.object({
  code: z
    .string()
    .trim()
    .min(2)
    .max(40)
    .regex(/^[A-Z0-9_]+$/, 'uppercase letters, digits and underscores'),
  name: z.string().trim().min(1).max(120),
  description: z.string().trim().max(500).nullish(),
  allocation: costAllocation,
  sortOrder: z.number().int().min(-32768).max(32767).default(0),
});
export type CreateCostComponentTypeBody = z.infer<typeof createCostComponentTypeBody>;

export const updateCostComponentTypeBody = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
    description: z.string().trim().max(500).nullish(),
    sortOrder: z.number().int().min(-32768).max(32767).optional(),
    isActive: z.boolean().optional(),
    // `allocation` is deliberately absent: changing how an existing component is
    // allocated would silently reinterpret every stored value that uses it.
  })
  .refine((v) => Object.keys(v).length > 0, 'no fields to update');
export type UpdateCostComponentTypeBody = z.infer<typeof updateCostComponentTypeBody>;

export const costComponentType = z.object({
  id: z.number().int(),
  code: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  allocation: costAllocation,
  sortOrder: z.number().int(),
  isActive: z.boolean(),
  createdAt: z.string(),
});
export type CostComponentType = z.infer<typeof costComponentType>;

export const costComponentTypeQuery = z.object({
  includeInactive: z
    .union([z.boolean(), z.enum(['true', 'false'])])
    .default(false)
    .transform((v) => v === true || v === 'true'),
});
export type CostComponentTypeQuery = z.infer<typeof costComponentTypeQuery>;

/* ---------------------------------------------------------- suppliers (min) */

export const createSupplierBody = z.object({
  code: z
    .string()
    .trim()
    .min(1)
    .max(32)
    .regex(/^[A-Z0-9-]+$/, 'uppercase letters, digits and hyphens'),
  name: z.string().trim().min(1).max(200),
  currency: z.string().trim().length(3).toUpperCase().default('GBP'),
  contactName: z.string().trim().max(160).nullish(),
  contactEmail: z.string().trim().email().max(255).nullish(),
  website: z.string().trim().url().max(500).nullish(),
  leadTimeDays: z.number().int().min(0).max(365).nullish(),
  notes: z.string().trim().max(2000).nullish(),
});
export type CreateSupplierBody = z.infer<typeof createSupplierBody>;

export const updateSupplierBody = createSupplierBody
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'no fields to update');
export type UpdateSupplierBody = z.infer<typeof updateSupplierBody>;

export const supplier = z.object({
  id: z.number().int(),
  code: z.string(),
  name: z.string(),
  currency: z.string(),
  contactName: z.string().nullable(),
  contactEmail: z.string().nullable(),
  website: z.string().nullable(),
  leadTimeDays: z.number().int().nullable(),
  notes: z.string().nullable(),
  isArchived: z.boolean(),
  createdAt: z.string(),
});
export type Supplier = z.infer<typeof supplier>;

/* ------------------------------------------------------------ cost build-up */

export const costLineInput = z.object({
  componentTypeId: z.number().int().positive(),
  value: moneyString,
  notes: z.string().trim().max(500).nullish(),
});
export type CostLineInput = z.infer<typeof costLineInput>;

export const createVariantCostBody = z.object({
  variantId: z.number().int().positive(),
  /** Null means "however we source it" — the fallback when no supplier matches. */
  supplierId: z.number().int().positive().nullable().default(null),
  supplierUnitPrice: moneyString,
  currency: z.string().trim().length(3).toUpperCase().default('GBP'),
  /** The quantity the per_order components were quoted against. */
  defaultOrderQty: z.number().int().positive().default(1),
  effectiveFrom: isoDate,
  effectiveTo: isoDate.nullish(),
  notes: z.string().trim().max(1000).nullish(),
  lines: z.array(costLineInput).max(50).default([]),
});
export type CreateVariantCostBody = z.infer<typeof createVariantCostBody>;

export const updateVariantCostBody = z
  .object({
    supplierUnitPrice: moneyString.optional(),
    currency: z.string().trim().length(3).toUpperCase().optional(),
    defaultOrderQty: z.number().int().positive().optional(),
    effectiveFrom: isoDate.optional(),
    effectiveTo: isoDate.nullish(),
    notes: z.string().trim().max(1000).nullish(),
    /** Supplied lines REPLACE the existing set. */
    lines: z.array(costLineInput).max(50).optional(),
  })
  .refine((v) => Object.keys(v).length > 0, 'no fields to update');
export type UpdateVariantCostBody = z.infer<typeof updateVariantCostBody>;

export const variantCostLine = z.object({
  id: z.number().int(),
  componentTypeId: z.number().int(),
  code: z.string(),
  name: z.string(),
  allocation: costAllocation,
  value: moneyString,
  /** Display order inherited from the component type; does not affect arithmetic. */
  sortOrder: z.number().int(),
  notes: z.string().nullable(),
});
export type VariantCostLine = z.infer<typeof variantCostLine>;

export const variantCost = z.object({
  id: z.number().int(),
  variantId: z.number().int(),
  supplierId: z.number().int().nullable(),
  supplierName: z.string().nullable(),
  supplierUnitPrice: moneyString,
  currency: z.string(),
  defaultOrderQty: z.number().int(),
  effectiveFrom: z.string(),
  effectiveTo: z.string().nullable(),
  notes: z.string().nullable(),
  createdAt: z.string(),
  lines: z.array(variantCostLine),
});
export type VariantCost = z.infer<typeof variantCost>;

/* ----------------------------------------------------------- landed cost */

export const landedCostComponent = z.object({
  componentTypeId: z.number().int(),
  code: z.string(),
  name: z.string(),
  allocation: costAllocation,
  value: moneyString,
  perUnit: moneyString,
  total: moneyString,
});
export type LandedCostComponent = z.infer<typeof landedCostComponent>;

export const landedCostBreakdown = z.object({
  quantity: z.number().int(),
  supplierUnitPrice: moneyString,
  supplierTotal: moneyString,
  components: z.array(landedCostComponent),
  componentsPerUnit: moneyString,
  landedUnitCost: moneyString,
  landedTotalCost: moneyString,
});
export type LandedCostBreakdown = z.infer<typeof landedCostBreakdown>;

/**
 * The full costing picture for a variant. `landed` is the planning number;
 * `movingAverage` is what stock actually cost. They are returned side by side
 * and never conflated — see `comparison` for the gap between them.
 */
export const variantCostingSummary = z.object({
  variantId: z.number().int(),
  sku: z.string(),
  productName: z.string(),
  asOf: z.string(),
  /** The effective cost build-up used, or null if none covers the date. */
  appliedCost: variantCost.nullable(),
  landed: landedCostBreakdown.nullable(),
  /** Moving average per warehouse — what was actually paid. */
  movingAverage: z.array(
    z.object({
      warehouseId: z.number().int(),
      warehouseCode: z.string(),
      onHand: z.number().int(),
      avgUnitCost: moneyString,
      stockValue: moneyString,
    }),
  ),
  /** Weighted across warehouses; null when nothing is on hand. */
  weightedAverageUnitCost: moneyString.nullable(),
  comparison: z
    .object({
      landedUnitCost: moneyString,
      averageUnitCost: moneyString,
      /** landed - average. Positive means stock is held below current landed cost. */
      difference: moneyString,
      differencePercent: z.string(),
    })
    .nullable(),
});
export type VariantCostingSummary = z.infer<typeof variantCostingSummary>;

export const landedCostQuery = z.object({
  /** Units to spread per_order components across. Defaults to the build-up's quantity. */
  quantity: z.coerce.number().int().positive().max(1000000).optional(),
  supplierId: z.coerce.number().int().positive().optional(),
  asOf: isoDate.optional(),
});
export type LandedCostQuery = z.infer<typeof landedCostQuery>;

export const costHistoryQuery = paginationQuery.extend({
  supplierId: z.coerce.number().int().positive().optional(),
});
export type CostHistoryQuery = z.infer<typeof costHistoryQuery>;

/** Ad-hoc calculation against arbitrary numbers — no variant required. */
export const previewLandedCostBody = z.object({
  supplierUnitPrice: moneyString,
  quantity: z.number().int().positive().max(1000000),
  lines: z.array(costLineInput).max(50).default([]),
});
export type PreviewLandedCostBody = z.infer<typeof previewLandedCostBody>;

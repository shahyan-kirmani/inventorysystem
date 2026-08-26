import type { CostAllocation } from '@inventory/shared';
import { Decimal, toMoneyString } from '../../lib/money';

/**
 * The landed-cost calculator. Pure arithmetic — no database, no I/O — so it can
 * be unit-tested exhaustively and reused by the what-if pricing screen later.
 *
 * LANDED COST is what a unit is expected to cost to acquire: the supplier price
 * plus every component that attaches to it. It is a PLANNING number.
 *
 * It is NOT stock_items.avg_unit_cost, which is the moving average of what was
 * actually paid on receipt and is the only figure COGS is ever snapshotted from
 * (hard rule 8). The two are deliberately separate everywhere: different tables,
 * different endpoints, different labels in the UI. Landed cost tells you what a
 * purchase *should* cost; average cost tells you what your stock *did* cost.
 *
 * The calculator knows only the three allocation strategies. It never switches
 * on a component's code or name, which is what makes a brand new component type
 * a pure data change: insert the type, add a line, and it appears in the
 * breakdown with no code touched.
 */

export interface CostComponentInput {
  componentTypeId: number;
  code: string;
  name: string;
  allocation: CostAllocation;
  /** Pounds for per_unit and per_order; a percentage for percent_of_supplier. */
  value: string;
  sortOrder?: number;
}

export interface LandedCostInput {
  supplierUnitPrice: string;
  /** Units the per_order components are spread across. Must be >= 1. */
  quantity: number;
  components: readonly CostComponentInput[];
}

export interface LandedCostComponent {
  componentTypeId: number;
  code: string;
  name: string;
  allocation: CostAllocation;
  /** The stored value, echoed back so the UI can show the input beside the result. */
  value: string;
  /** What this component contributes to ONE unit. */
  perUnit: string;
  /** What it contributes across the whole quantity. */
  total: string;
}

export interface LandedCostBreakdown {
  quantity: number;
  supplierUnitPrice: string;
  /** supplierUnitPrice * quantity. */
  supplierTotal: string;
  components: LandedCostComponent[];
  /** Every component's per-unit contribution, excluding the supplier price. */
  componentsPerUnit: string;
  /** The number that matters: supplier price plus all components, per unit. */
  landedUnitCost: string;
  /** landedUnitCost * quantity, computed at full precision then rounded once. */
  landedTotalCost: string;
}

/**
 * Per-unit contribution of one component at FULL precision. Rounding happens
 * once at the end, so allocating £75 across 3 units does not lose a penny.
 */
function perUnitContribution(
  component: CostComponentInput,
  supplierUnitPrice: Decimal,
  quantity: number,
): Decimal {
  const value = new Decimal(component.value);

  switch (component.allocation) {
    case 'per_unit':
      return value;

    case 'per_order':
      // Spread across the run. quantity is guaranteed >= 1 by the caller.
      return value.dividedBy(quantity);

    case 'percent_of_supplier':
      return supplierUnitPrice.times(value).dividedBy(100);

    default: {
      // Exhaustiveness guard: a new allocation strategy must be handled here,
      // and TypeScript will fail the build until it is.
      const unreachable: never = component.allocation;
      throw new Error(`Unhandled cost allocation: ${String(unreachable)}`);
    }
  }
}

export function calculateLandedCost(input: LandedCostInput): LandedCostBreakdown {
  if (!Number.isInteger(input.quantity) || input.quantity < 1) {
    throw new Error('Landed cost requires a whole quantity of at least 1');
  }

  const supplierUnitPrice = new Decimal(input.supplierUnitPrice);
  const quantity = input.quantity;

  const ordered = [...input.components].sort(
    (a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0) || a.code.localeCompare(b.code, 'en'),
  );

  let componentsPerUnit = new Decimal(0);
  const components: LandedCostComponent[] = [];

  for (const component of ordered) {
    const perUnit = perUnitContribution(component, supplierUnitPrice, quantity);
    componentsPerUnit = componentsPerUnit.plus(perUnit);

    components.push({
      componentTypeId: component.componentTypeId,
      code: component.code,
      name: component.name,
      allocation: component.allocation,
      value: toMoneyString(component.value),
      perUnit: toMoneyString(perUnit),
      total: toMoneyString(perUnit.times(quantity)),
    });
  }

  const landedUnitCost = supplierUnitPrice.plus(componentsPerUnit);

  return {
    quantity,
    supplierUnitPrice: toMoneyString(supplierUnitPrice),
    supplierTotal: toMoneyString(supplierUnitPrice.times(quantity)),
    components,
    componentsPerUnit: toMoneyString(componentsPerUnit),
    landedUnitCost: toMoneyString(landedUnitCost),
    // Rounded once from the unrounded unit cost, so the total never drifts from
    // the sum of its parts by accumulated rounding.
    landedTotalCost: toMoneyString(landedUnitCost.times(quantity)),
  };
}

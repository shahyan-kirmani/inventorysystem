import { Decimal, toMoneyString } from '../../lib/money';

/**
 * Reorder maths. Pure — no database — so every input can be shown on screen
 * beside the number, which is the whole point of the phase 10 requirement.
 *
 *   avgDailySales      units sold per day over the demand window
 *   demandOverLeadTime avgDailySales * leadTimeDays
 *   safetyStock        avgDailySales * safetyStockDays
 *   reorderPoint       demandOverLeadTime + safetyStock  (unless set by hand)
 *   projected          onHand - reserved + inTransit
 *   suggestedOrderQty  reorderPoint + demandOverReview - projected
 *
 * Nothing here rounds money; quantities are whole units and always round UP,
 * because ordering 4.2 units means ordering 5.
 */

export interface ReorderInputs {
  /** Units sold over the window, from the stock ledger. */
  unitsSoldInWindow: number;
  demandWindowDays: number;
  leadTimeDays: number;
  safetyStockDays: number;
  /** Days of demand a single order should cover beyond the reorder point. */
  reviewPeriodDays: number;
  onHand: number;
  reserved: number;
  inTransit: number;
  /** Set to override the derived reorder point. */
  reorderPointOverride: number | null;
  minOrderQty: number;
}

export interface ReorderResult {
  /** Every input, echoed so the screen can show the working. */
  unitsSoldInWindow: number;
  demandWindowDays: number;
  leadTimeDays: number;
  safetyStockDays: number;
  reviewPeriodDays: number;
  onHand: number;
  reserved: number;
  inTransit: number;

  avgDailySales: string;
  demandOverLeadTime: number;
  safetyStock: number;
  reorderPoint: number;
  reorderPointIsOverride: boolean;
  projected: number;
  available: number;

  /** True when projected has fallen to or below the reorder point. */
  belowReorderPoint: boolean;
  /** How many units short of the reorder point, floored at zero. */
  shortfall: number;
  suggestedOrderQty: number;
  /** Days of cover left at the current rate. Null when nothing is selling. */
  daysOfCover: string | null;
}

function ceilToInt(value: Decimal): number {
  return value.ceil().toNumber();
}

export function calculateReorder(input: ReorderInputs): ReorderResult {
  const windowDays = Math.max(1, input.demandWindowDays);

  const avgDailySales = new Decimal(Math.max(0, input.unitsSoldInWindow)).dividedBy(windowDays);

  const demandOverLeadTime = ceilToInt(avgDailySales.times(Math.max(0, input.leadTimeDays)));
  const safetyStock = ceilToInt(avgDailySales.times(Math.max(0, input.safetyStockDays)));

  const reorderPointIsOverride = input.reorderPointOverride !== null;
  const reorderPoint = reorderPointIsOverride
    ? Math.max(0, input.reorderPointOverride!)
    : demandOverLeadTime + safetyStock;

  const projected = input.onHand - input.reserved + input.inTransit;
  const available = input.onHand - input.reserved;

  // Ordering only up to the reorder point would trigger another order the very
  // next day, so a suggestion also covers the review period.
  const demandOverReview = ceilToInt(avgDailySales.times(Math.max(0, input.reviewPeriodDays)));
  const target = reorderPoint + demandOverReview;

  const belowReorderPoint = projected <= reorderPoint;
  const shortfall = Math.max(0, reorderPoint - projected);

  const rawSuggestion = Math.max(0, target - projected);
  const suggestedOrderQty =
    rawSuggestion === 0 ? 0 : Math.max(rawSuggestion, Math.max(1, input.minOrderQty));

  return {
    unitsSoldInWindow: input.unitsSoldInWindow,
    demandWindowDays: input.demandWindowDays,
    leadTimeDays: input.leadTimeDays,
    safetyStockDays: input.safetyStockDays,
    reviewPeriodDays: input.reviewPeriodDays,
    onHand: input.onHand,
    reserved: input.reserved,
    inTransit: input.inTransit,

    avgDailySales: toMoneyString(avgDailySales),
    demandOverLeadTime,
    safetyStock,
    reorderPoint,
    reorderPointIsOverride,
    projected,
    available,

    belowReorderPoint,
    shortfall,
    suggestedOrderQty,
    daysOfCover: avgDailySales.isZero()
      ? null
      : new Decimal(Math.max(0, projected)).dividedBy(avgDailySales).toFixed(1),
  };
}

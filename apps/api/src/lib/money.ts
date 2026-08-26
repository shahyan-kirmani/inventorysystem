import Decimal from 'decimal.js';

/**
 * Hard rule 1: money is decimal.js in TypeScript, DECIMAL(18,4) in MySQL.
 * Never do JS number arithmetic on money. Values cross the DB and the wire as
 * fixed-scale strings.
 */
Decimal.set({ precision: 34, rounding: Decimal.ROUND_HALF_UP, toExpNeg: -30, toExpPos: 30 });

export const MONEY_SCALE = 4;

export type MoneyInput = string | Decimal;

export function money(value: MoneyInput): Decimal {
  return value instanceof Decimal ? value : new Decimal(value);
}

/** Serialise for storage or transport: always exactly 4 fraction digits. */
export function toMoneyString(value: MoneyInput): string {
  return money(value).toFixed(MONEY_SCALE, Decimal.ROUND_HALF_UP);
}

export const ZERO_MONEY = '0.0000';

export function sumMoney(values: readonly MoneyInput[]): Decimal {
  return values.reduce<Decimal>((acc, v) => acc.plus(money(v)), new Decimal(0));
}

/**
 * Weighted-average cost on receipt (CLAUDE.md):
 *   new_avg = (on_hand * old_avg + qty * unit_cost) / (on_hand + qty)
 * Quantities are integers; the arithmetic stays in Decimal throughout.
 */
export function weightedAverageCost(
  onHand: number,
  oldAvg: MoneyInput,
  receivedQty: number,
  unitCost: MoneyInput,
): string {
  const total = onHand + receivedQty;
  if (total <= 0) return toMoneyString(unitCost);
  const value = money(oldAvg).times(onHand).plus(money(unitCost).times(receivedQty));
  return toMoneyString(value.dividedBy(total));
}

export { Decimal };

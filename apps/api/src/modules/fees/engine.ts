import type { FeeBasis, FeeMethod, FeeScope } from '@inventory/shared';
import { FEE_SCOPE_RANK } from '@inventory/shared';
import { Decimal, toMoneyString } from '../../lib/money';

/**
 * The fee engine. Pure arithmetic — no database, no I/O — so the resolution
 * rules can be tested exhaustively and reused by the what-if calculator.
 *
 * Resolution, per CLAUDE.md:
 *  1. collect active rules matching the order's platform and date
 *  2. keep the MOST SPECIFIC scope per fee_type
 *     (listing > variant > product > category > platform)
 *  3. sort by priority
 *  4. evaluate in order, so later rules see amounts earlier ones deducted
 */

export interface FeeTier {
  minBasis: string;
  maxBasis: string | null;
  method: 'percentage' | 'fixed';
  value: string;
}

export interface CandidateRule {
  ruleId: number;
  feeTypeId: number;
  feeCode: string;
  feeName: string;
  isDeduction: boolean;
  scope: FeeScope;
  basis: FeeBasis;
  method: FeeMethod;
  value: string;
  minAmount: string | null;
  maxAmount: string | null;
  priority: number;
  effectiveFrom: string;
  tiers: FeeTier[];
  /** Which of the order's lines this rule matched. Empty for platform scope. */
  matchedLineIds?: number[];
}

export interface FeeContext {
  /** Sum of line totals after line discounts. */
  orderGross: string;
  /** Order-level discount, already excluded from orderGross if it was a line one. */
  discounts: string;
  shippingCharged: string;
  /** Per-line totals, used when a rule is scoped narrower than the whole order. */
  lineTotals: { orderLineId: number; total: string }[];
}

export interface ComputedFee {
  ruleId: number;
  feeTypeId: number;
  feeCode: string;
  feeName: string;
  scope: FeeScope;
  basis: FeeBasis;
  method: FeeMethod;
  ruleValue: string;
  /** What the rule was applied to. */
  basisAmount: string;
  /** The resulting fee. Always non-negative. */
  amount: string;
  isDeduction: boolean;
  sequence: number;
}

export interface FeeResult {
  fees: ComputedFee[];
  totalFees: string;
  /**
   * order_gross - discounts + shipping_charged - sum(fees)
   * exactly as CLAUDE.md defines it.
   */
  estimatedSettlement: string;
}

/**
 * Step 2: one rule per fee type, the most specific scope winning. Ties on scope
 * break on the later effective date, then the higher rule id — so re-issuing a
 * rule at the same scope supersedes the old one.
 */
export function selectMostSpecific(candidates: readonly CandidateRule[]): CandidateRule[] {
  const best = new Map<number, CandidateRule>();

  for (const candidate of candidates) {
    const current = best.get(candidate.feeTypeId);
    if (!current) {
      best.set(candidate.feeTypeId, candidate);
      continue;
    }

    const rank = FEE_SCOPE_RANK[candidate.scope] - FEE_SCOPE_RANK[current.scope];
    if (rank > 0) {
      best.set(candidate.feeTypeId, candidate);
    } else if (rank === 0) {
      if (candidate.effectiveFrom > current.effectiveFrom) best.set(candidate.feeTypeId, candidate);
      else if (candidate.effectiveFrom === current.effectiveFrom && candidate.ruleId > current.ruleId) {
        best.set(candidate.feeTypeId, candidate);
      }
    }
  }

  // Step 3: priority order, ties broken by rule id so the result is stable.
  return [...best.values()].sort(
    (a, b) => a.priority - b.priority || a.ruleId - b.ruleId,
  );
}

/** The band covering `basis`. Bands are half-open: [minBasis, maxBasis). */
function findTier(tiers: readonly FeeTier[], basis: Decimal): FeeTier | null {
  for (const tier of tiers) {
    const min = new Decimal(tier.minBasis);
    if (basis.lessThan(min)) continue;
    if (tier.maxBasis !== null && basis.greaterThanOrEqualTo(new Decimal(tier.maxBasis))) {
      continue;
    }
    return tier;
  }
  return null;
}

/**
 * The amount a rule is charged on. `settlement` is what makes evaluation order
 * matter: a rule on that basis sees whatever earlier rules have already left.
 */
function basisAmount(
  rule: CandidateRule,
  context: FeeContext,
  runningSettlement: Decimal,
): Decimal {
  switch (rule.basis) {
    case 'order_gross':
      return new Decimal(context.orderGross);

    case 'item_price': {
      // Scoped rules charge only on the lines they matched.
      if (rule.matchedLineIds && rule.matchedLineIds.length > 0) {
        const matched = new Set(rule.matchedLineIds);
        return context.lineTotals
          .filter((line) => matched.has(line.orderLineId))
          .reduce((sum, line) => sum.plus(line.total), new Decimal(0));
      }
      return context.lineTotals.reduce((sum, line) => sum.plus(line.total), new Decimal(0));
    }

    case 'shipping':
      return new Decimal(context.shippingCharged);

    case 'settlement':
      return runningSettlement;

    case 'flat':
      return new Decimal(0);

    default: {
      const unreachable: never = rule.basis;
      throw new Error(`Unhandled fee basis: ${String(unreachable)}`);
    }
  }
}

function rawAmount(rule: CandidateRule, basis: Decimal): Decimal {
  switch (rule.method) {
    case 'percentage':
      return basis.times(rule.value).dividedBy(100);

    case 'fixed':
      return new Decimal(rule.value);

    case 'tiered': {
      const tier = findTier(rule.tiers, basis);
      if (!tier) return new Decimal(0);
      return tier.method === 'percentage'
        ? basis.times(tier.value).dividedBy(100)
        : new Decimal(tier.value);
    }

    default: {
      const unreachable: never = rule.method;
      throw new Error(`Unhandled fee method: ${String(unreachable)}`);
    }
  }
}

/**
 * Step 4. Rules are evaluated in priority order and each deduction reduces the
 * running settlement, so a `settlement`-basis rule later in the list charges on
 * what is actually left.
 */
export function computeFees(
  candidates: readonly CandidateRule[],
  context: FeeContext,
): FeeResult {
  const selected = selectMostSpecific(candidates);

  const gross = new Decimal(context.orderGross)
    .minus(context.discounts)
    .plus(context.shippingCharged);

  let runningSettlement = gross;
  const fees: ComputedFee[] = [];
  let sequence = 0;

  for (const rule of selected) {
    const basis = basisAmount(rule, context, runningSettlement);
    let amount = rawAmount(rule, basis);

    // A fee is a magnitude; direction is carried by isDeduction.
    if (amount.isNegative()) amount = amount.negated();

    if (rule.minAmount !== null && amount.lessThan(rule.minAmount)) {
      amount = new Decimal(rule.minAmount);
    }
    if (rule.maxAmount !== null && amount.greaterThan(rule.maxAmount)) {
      amount = new Decimal(rule.maxAmount);
    }

    fees.push({
      ruleId: rule.ruleId,
      feeTypeId: rule.feeTypeId,
      feeCode: rule.feeCode,
      feeName: rule.feeName,
      scope: rule.scope,
      basis: rule.basis,
      method: rule.method,
      ruleValue: toMoneyString(rule.value),
      basisAmount: toMoneyString(basis),
      amount: toMoneyString(amount),
      isDeduction: rule.isDeduction,
      sequence: sequence++,
    });

    if (rule.isDeduction) runningSettlement = runningSettlement.minus(amount);
  }

  const totalFees = fees
    .filter((fee) => fee.isDeduction)
    .reduce((sum, fee) => sum.plus(fee.amount), new Decimal(0));

  return {
    fees,
    totalFees: toMoneyString(totalFees),
    estimatedSettlement: toMoneyString(gross.minus(totalFees)),
  };
}

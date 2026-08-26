import { describe, expect, it } from 'vitest';
import { Decimal, toMoneyString } from '../../lib/money';
import { computeFees, selectMostSpecific, type CandidateRule, type FeeContext } from './engine';

let nextId = 1;

function rule(overrides: Partial<CandidateRule> = {}): CandidateRule {
  return {
    ruleId: nextId++,
    feeTypeId: 1,
    feeCode: 'COMMISSION',
    feeName: 'Commission',
    isDeduction: true,
    scope: 'platform',
    basis: 'order_gross',
    method: 'percentage',
    value: '10.0000',
    minAmount: null,
    maxAmount: null,
    priority: 0,
    effectiveFrom: '2026-01-01',
    tiers: [],
    ...overrides,
  };
}

const context = (overrides: Partial<FeeContext> = {}): FeeContext => ({
  orderGross: '100.0000',
  discounts: '0.0000',
  shippingCharged: '0.0000',
  lineTotals: [{ orderLineId: 1, total: '100.0000' }],
  ...overrides,
});

describe('scope precedence', () => {
  it('keeps the most specific scope per fee type', () => {
    const selected = selectMostSpecific([
      rule({ scope: 'platform', value: '10.0000' }),
      rule({ scope: 'category', value: '9.0000' }),
      rule({ scope: 'variant', value: '7.0000' }),
      rule({ scope: 'product', value: '8.0000' }),
    ]);

    expect(selected).toHaveLength(1);
    expect(selected[0]).toMatchObject({ scope: 'variant', value: '7.0000' });
  });

  it('ranks listing above every other scope', () => {
    const selected = selectMostSpecific([
      rule({ scope: 'variant' }),
      rule({ scope: 'listing' }),
      rule({ scope: 'product' }),
    ]);
    expect(selected[0]!.scope).toBe('listing');
  });

  it('keeps one rule per fee type, not one overall', () => {
    const selected = selectMostSpecific([
      rule({ feeTypeId: 1, feeCode: 'COMMISSION', scope: 'platform' }),
      rule({ feeTypeId: 2, feeCode: 'PAYMENT', scope: 'variant' }),
      rule({ feeTypeId: 1, feeCode: 'COMMISSION', scope: 'variant' }),
    ]);

    expect(selected).toHaveLength(2);
    expect(selected.map((r) => r.feeTypeId).sort()).toEqual([1, 2]);
    expect(selected.find((r) => r.feeTypeId === 1)!.scope).toBe('variant');
  });

  it('breaks a scope tie on the later effective date', () => {
    const selected = selectMostSpecific([
      rule({ scope: 'platform', effectiveFrom: '2026-01-01', value: '10.0000' }),
      rule({ scope: 'platform', effectiveFrom: '2026-06-01', value: '12.0000' }),
    ]);
    expect(selected[0]!.value).toBe('12.0000');
  });

  it('sorts the survivors by priority', () => {
    const selected = selectMostSpecific([
      rule({ feeTypeId: 1, priority: 30 }),
      rule({ feeTypeId: 2, priority: 10 }),
      rule({ feeTypeId: 3, priority: 20 }),
    ]);
    expect(selected.map((r) => r.priority)).toEqual([10, 20, 30]);
  });
});

describe('fee methods', () => {
  it('computes a percentage of the basis', () => {
    const result = computeFees([rule({ method: 'percentage', value: '12.5000' })], context());
    expect(result.fees[0]!.amount).toBe('12.5000');
    expect(result.fees[0]!.basisAmount).toBe('100.0000');
  });

  it('computes a fixed amount regardless of the basis', () => {
    const result = computeFees([rule({ method: 'fixed', value: '0.3000' })], context());
    expect(result.fees[0]!.amount).toBe('0.3000');
  });

  it('picks the band a tiered rule falls into', () => {
    const tiered = rule({
      method: 'tiered',
      tiers: [
        { minBasis: '0.0000', maxBasis: '100.0000', method: 'percentage', value: '8.0000' },
        { minBasis: '100.0000', maxBasis: null, method: 'percentage', value: '5.0000' },
      ],
    });

    const low = computeFees([tiered], context({ orderGross: '50.0000' }));
    expect(low.fees[0]!.amount).toBe('4.0000'); // 8% of 50

    const high = computeFees([tiered], context({ orderGross: '200.0000' }));
    expect(high.fees[0]!.amount).toBe('10.0000'); // 5% of 200
  });

  it('treats tier bands as half-open, so the boundary belongs to the upper band', () => {
    const tiered = rule({
      method: 'tiered',
      tiers: [
        { minBasis: '0.0000', maxBasis: '100.0000', method: 'percentage', value: '10.0000' },
        { minBasis: '100.0000', maxBasis: null, method: 'fixed', value: '1.0000' },
      ],
    });

    const atBoundary = computeFees([tiered], context({ orderGross: '100.0000' }));
    expect(atBoundary.fees[0]!.amount).toBe('1.0000');
  });

  it('charges nothing when no tier covers the basis', () => {
    const tiered = rule({
      method: 'tiered',
      tiers: [
        { minBasis: '500.0000', maxBasis: null, method: 'percentage', value: '10.0000' },
      ],
    });
    expect(computeFees([tiered], context()).fees[0]!.amount).toBe('0.0000');
  });
});

describe('fee bases', () => {
  it('charges shipping fees on the shipping amount only', () => {
    const result = computeFees(
      [rule({ basis: 'shipping', method: 'percentage', value: '50.0000' })],
      context({ shippingCharged: '4.0000' }),
    );
    expect(result.fees[0]!.basisAmount).toBe('4.0000');
    expect(result.fees[0]!.amount).toBe('2.0000');
  });

  it('charges an item_price rule on the matched lines only', () => {
    const result = computeFees(
      [
        rule({
          scope: 'variant',
          basis: 'item_price',
          method: 'percentage',
          value: '10.0000',
          matchedLineIds: [2],
        }),
      ],
      context({
        orderGross: '150.0000',
        lineTotals: [
          { orderLineId: 1, total: '100.0000' },
          { orderLineId: 2, total: '50.0000' },
        ],
      }),
    );

    // 10% of the matched line's 50, not of the whole 150.
    expect(result.fees[0]!.basisAmount).toBe('50.0000');
    expect(result.fees[0]!.amount).toBe('5.0000');
  });

  it('ignores the basis entirely for a flat fee', () => {
    const result = computeFees(
      [rule({ basis: 'flat', method: 'fixed', value: '0.2500' })],
      context({ orderGross: '9999.0000' }),
    );
    expect(result.fees[0]!.basisAmount).toBe('0.0000');
    expect(result.fees[0]!.amount).toBe('0.2500');
  });
});

/**
 * The ordering rule from CLAUDE.md: later rules see amounts earlier ones
 * deducted. This is the whole reason `priority` exists.
 */
describe('evaluation order', () => {
  it('lets a settlement-basis rule see what earlier rules deducted', () => {
    const result = computeFees(
      [
        rule({
          feeTypeId: 1,
          feeCode: 'COMMISSION',
          priority: 10,
          basis: 'order_gross',
          method: 'percentage',
          value: '20.0000',
        }),
        rule({
          feeTypeId: 2,
          feeCode: 'PAYOUT',
          priority: 20,
          basis: 'settlement',
          method: 'percentage',
          value: '10.0000',
        }),
      ],
      context({ orderGross: '100.0000' }),
    );

    expect(result.fees[0]!.amount).toBe('20.0000'); // 20% of 100
    // The second charges on 100 - 20 = 80, not on the original 100.
    expect(result.fees[1]!.basisAmount).toBe('80.0000');
    expect(result.fees[1]!.amount).toBe('8.0000');
    expect(result.estimatedSettlement).toBe('72.0000');
  });

  it('changes the outcome when the priorities are swapped', () => {
    const commission = rule({
      feeTypeId: 1,
      basis: 'order_gross',
      method: 'percentage',
      value: '20.0000',
    });
    const payout = rule({
      feeTypeId: 2,
      basis: 'settlement',
      method: 'percentage',
      value: '10.0000',
    });

    const commissionFirst = computeFees(
      [{ ...commission, priority: 10 }, { ...payout, priority: 20 }],
      context(),
    );
    const payoutFirst = computeFees(
      [{ ...commission, priority: 20 }, { ...payout, priority: 10 }],
      context(),
    );

    expect(commissionFirst.fees[1]!.amount).toBe('8.0000'); // 10% of 80
    expect(payoutFirst.fees[0]!.amount).toBe('10.0000'); // 10% of 100
    expect(commissionFirst.estimatedSettlement).not.toBe(payoutFirst.estimatedSettlement);
  });

  it('a non-deduction fee does not reduce the running settlement', () => {
    const result = computeFees(
      [
        rule({ feeTypeId: 1, priority: 10, isDeduction: false, method: 'fixed', value: '5.0000' }),
        rule({ feeTypeId: 2, priority: 20, basis: 'settlement', method: 'percentage', value: '10.0000' }),
      ],
      context({ orderGross: '100.0000' }),
    );

    expect(result.fees[1]!.basisAmount).toBe('100.0000'); // untouched by the first
    expect(result.totalFees).toBe('10.0000'); // only deductions count
  });
});

describe('caps and floors', () => {
  it('applies a maximum', () => {
    const result = computeFees(
      [rule({ method: 'percentage', value: '10.0000', maxAmount: '5.0000' })],
      context({ orderGross: '1000.0000' }),
    );
    expect(result.fees[0]!.amount).toBe('5.0000'); // would have been 100
  });

  it('applies a minimum', () => {
    const result = computeFees(
      [rule({ method: 'percentage', value: '10.0000', minAmount: '1.0000' })],
      context({ orderGross: '2.0000' }),
    );
    expect(result.fees[0]!.amount).toBe('1.0000'); // would have been 0.20
  });
});

describe('the settlement formula', () => {
  it('matches CLAUDE.md: gross - discounts + shipping - fees', () => {
    const result = computeFees(
      [rule({ method: 'percentage', value: '10.0000' })],
      context({ orderGross: '100.0000', discounts: '5.0000', shippingCharged: '4.0000' }),
    );

    // 100 - 5 + 4 = 99, minus a 10% fee on gross (10.00) = 89.00
    expect(result.totalFees).toBe('10.0000');
    expect(result.estimatedSettlement).toBe('89.0000');
  });

  it('returns the full amount when there are no rules', () => {
    const result = computeFees([], context({ orderGross: '100.0000', shippingCharged: '4.0000' }));
    expect(result.fees).toHaveLength(0);
    expect(result.totalFees).toBe('0.0000');
    expect(result.estimatedSettlement).toBe('104.0000');
  });

  it('never produces a negative fee', () => {
    const result = computeFees([rule({ method: 'fixed', value: '-5.0000' })], context());
    expect(result.fees[0]!.amount).toBe('5.0000');
  });

  it('keeps full precision through a percentage chain and stays self-consistent', () => {
    const result = computeFees(
      [
        rule({ feeTypeId: 1, priority: 1, method: 'percentage', value: '3.3333' }),
        rule({ feeTypeId: 2, priority: 2, basis: 'settlement', method: 'percentage', value: '3.3333' }),
      ],
      context({ orderGross: '99.9900' }),
    );

    expect(result.fees[0]!.amount).toBe('3.3330'); // 3.3333% of 99.99
    // The second charges on what the first left behind.
    expect(result.fees[1]!.basisAmount).toBe('96.6570');

    // The settlement must equal gross minus the fee amounts as STORED, so the
    // payout always reconciles against the rows the customer can see.
    const feeTotal = result.fees
      .filter((fee) => fee.isDeduction)
      .reduce((sum, fee) => sum.plus(fee.amount), new Decimal(0));

    expect(result.totalFees).toBe(toMoneyString(feeTotal));
    expect(result.estimatedSettlement).toBe(
      toMoneyString(new Decimal('99.9900').minus(feeTotal)),
    );
  });
});

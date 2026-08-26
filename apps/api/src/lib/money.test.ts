import { describe, expect, it } from 'vitest';
import { Decimal, sumMoney, toMoneyString, weightedAverageCost } from './money';

describe('money', () => {
  it('serialises at exactly 4 decimal places', () => {
    expect(toMoneyString('4')).toBe('4.0000');
    expect(toMoneyString('4.12345')).toBe('4.1235');
    expect(toMoneyString(new Decimal('0.1').plus('0.2'))).toBe('0.3000');
  });

  it('does not lose precision the way JS numbers do', () => {
    expect(0.1 + 0.2).not.toBe(0.3);
    expect(sumMoney(['0.1', '0.2']).toString()).toBe('0.3');
  });

  it('computes weighted average cost per CLAUDE.md', () => {
    // Phase 2 acceptance, unit-level: 10 @ 4.00 then 10 @ 6.00 → avg exactly 5.0000
    const afterFirst = weightedAverageCost(0, '0.0000', 10, '4.0000');
    expect(afterFirst).toBe('4.0000');

    const afterSecond = weightedAverageCost(10, afterFirst, 10, '6.0000');
    expect(afterSecond).toBe('5.0000');
  });

  it('falls back to the receipt cost when there is no stock on hand', () => {
    expect(weightedAverageCost(0, '99.0000', 5, '3.5000')).toBe('3.5000');
  });

  it('rounds half up at the 4th decimal', () => {
    expect(weightedAverageCost(3, '1.0000', 1, '1.0002')).toBe('1.0001');
  });
});

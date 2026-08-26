import { describe, expect, it } from 'vitest';
import { calculateLandedCost, type CostComponentInput } from './landed-cost';

const component = (
  overrides: Partial<CostComponentInput> & Pick<CostComponentInput, 'allocation' | 'value'>,
): CostComponentInput => ({
  componentTypeId: 1,
  code: 'TEST',
  name: 'Test component',
  sortOrder: 0,
  ...overrides,
});

describe('landed cost: allocation strategies', () => {
  it('adds a per_unit component once per unit', () => {
    const result = calculateLandedCost({
      supplierUnitPrice: '10.0000',
      quantity: 5,
      components: [component({ allocation: 'per_unit', value: '0.4000', code: 'PACK' })],
    });

    expect(result.components[0]!.perUnit).toBe('0.4000');
    expect(result.components[0]!.total).toBe('2.0000');
    expect(result.landedUnitCost).toBe('10.4000');
    expect(result.landedTotalCost).toBe('52.0000');
  });

  it('splits a per_order component across the quantity', () => {
    const result = calculateLandedCost({
      supplierUnitPrice: '10.0000',
      quantity: 500,
      components: [component({ allocation: 'per_order', value: '75.0000', code: 'FREIGHT' })],
    });

    expect(result.components[0]!.perUnit).toBe('0.1500'); // 75 / 500
    expect(result.components[0]!.total).toBe('75.0000');
    expect(result.landedUnitCost).toBe('10.1500');
  });

  it('takes a percent_of_supplier component off the supplier price only', () => {
    const result = calculateLandedCost({
      supplierUnitPrice: '10.0000',
      quantity: 1,
      components: [
        component({ allocation: 'percent_of_supplier', value: '4.0000', code: 'DUTY' }),
        // A per_unit component must NOT be included in the percentage base.
        component({ allocation: 'per_unit', value: '5.0000', code: 'PACK', componentTypeId: 2 }),
      ],
    });

    const duty = result.components.find((c) => c.code === 'DUTY')!;
    expect(duty.perUnit).toBe('0.4000'); // 4% of 10, not of 15
    expect(result.landedUnitCost).toBe('15.4000');
  });

  it('combines all three strategies in one build-up', () => {
    // 12.50 supplier + 0.40 packaging + (75 / 250 = 0.30) freight + 5% duty (0.625)
    const result = calculateLandedCost({
      supplierUnitPrice: '12.5000',
      quantity: 250,
      components: [
        component({ allocation: 'per_unit', value: '0.4000', code: 'PACK', componentTypeId: 1 }),
        component({ allocation: 'per_order', value: '75.0000', code: 'FREIGHT', componentTypeId: 2 }),
        component({
          allocation: 'percent_of_supplier',
          value: '5.0000',
          code: 'DUTY',
          componentTypeId: 3,
        }),
      ],
    });

    expect(result.componentsPerUnit).toBe('1.3250');
    expect(result.landedUnitCost).toBe('13.8250');
    expect(result.landedTotalCost).toBe('3456.2500');
    expect(result.supplierTotal).toBe('3125.0000');
  });
});

/**
 * Phase 3 acceptance: adding a brand new component type requires zero code
 * changes and immediately appears in landed cost.
 */
describe('ACCEPTANCE: a new component type needs no code changes', () => {
  it('picks up an unknown component code purely from its allocation', () => {
    const base = calculateLandedCost({
      supplierUnitPrice: '20.0000',
      quantity: 100,
      components: [component({ allocation: 'per_unit', value: '1.0000', code: 'PACK' })],
    });
    expect(base.landedUnitCost).toBe('21.0000');

    // A component type invented after the calculator was written. The code has
    // never been seen before; only its allocation matters.
    const withNewType = calculateLandedCost({
      supplierUnitPrice: '20.0000',
      quantity: 100,
      components: [
        component({ allocation: 'per_unit', value: '1.0000', code: 'PACK' }),
        component({
          componentTypeId: 99,
          code: 'CARBON_OFFSET_LEVY_2027',
          name: 'Carbon offset levy',
          allocation: 'per_order',
          value: '250.0000',
        }),
      ],
    });

    expect(withNewType.components).toHaveLength(2);
    expect(withNewType.components.find((c) => c.code === 'CARBON_OFFSET_LEVY_2027')!.perUnit).toBe(
      '2.5000',
    );
    expect(withNewType.landedUnitCost).toBe('23.5000');
  });

  it('handles any number of components of every allocation', () => {
    const result = calculateLandedCost({
      supplierUnitPrice: '100.0000',
      quantity: 10,
      components: Array.from({ length: 12 }, (_, i) =>
        component({
          componentTypeId: i + 1,
          code: `C${i}`,
          allocation: (['per_unit', 'per_order', 'percent_of_supplier'] as const)[i % 3]!,
          value: '3.0000',
        }),
      ),
    });

    // 4 per_unit @3 = 12 | 4 per_order @3/10 = 1.2 | 4 pct @3% of 100 = 12
    expect(result.components).toHaveLength(12);
    expect(result.componentsPerUnit).toBe('25.2000');
    expect(result.landedUnitCost).toBe('125.2000');
  });
});

describe('landed cost: precision', () => {
  it('does not lose a penny when a per_order cost divides unevenly', () => {
    // 100 / 3 = 33.333... — the total must still come back to 100.
    const result = calculateLandedCost({
      supplierUnitPrice: '0.0000',
      quantity: 3,
      components: [component({ allocation: 'per_order', value: '100.0000', code: 'FREIGHT' })],
    });

    expect(result.components[0]!.perUnit).toBe('33.3333');
    expect(result.landedTotalCost).toBe('100.0000');
  });

  it('rounds once at the end rather than accumulating error', () => {
    // Three components that each round badly on their own.
    const result = calculateLandedCost({
      supplierUnitPrice: '0.0000',
      quantity: 7,
      components: [
        component({ allocation: 'per_order', value: '10.0000', code: 'A', componentTypeId: 1 }),
        component({ allocation: 'per_order', value: '10.0000', code: 'B', componentTypeId: 2 }),
        component({ allocation: 'per_order', value: '10.0000', code: 'C', componentTypeId: 3 }),
      ],
    });

    // 30 / 7 = 4.285714..., times 7 back to exactly 30.
    expect(result.landedUnitCost).toBe('4.2857');
    expect(result.landedTotalCost).toBe('30.0000');
  });

  it('never uses JS number arithmetic on money', () => {
    // 0.1 + 0.2 in floating point is 0.30000000000000004.
    const result = calculateLandedCost({
      supplierUnitPrice: '0.1000',
      quantity: 1,
      components: [component({ allocation: 'per_unit', value: '0.2000', code: 'X' })],
    });

    expect(result.landedUnitCost).toBe('0.3000');
  });

  it('handles a large quantity without drift', () => {
    const result = calculateLandedCost({
      supplierUnitPrice: '1.2345',
      quantity: 100000,
      components: [component({ allocation: 'per_order', value: '9999.9900', code: 'SHIP' })],
    });

    expect(result.components[0]!.perUnit).toBe('0.1000');
    expect(result.landedUnitCost).toBe('1.3345');
  });
});

describe('landed cost: edges', () => {
  it('works with no components at all', () => {
    const result = calculateLandedCost({
      supplierUnitPrice: '7.5000',
      quantity: 4,
      components: [],
    });

    expect(result.componentsPerUnit).toBe('0.0000');
    expect(result.landedUnitCost).toBe('7.5000');
    expect(result.landedTotalCost).toBe('30.0000');
  });

  it('orders the breakdown by sortOrder then code', () => {
    const result = calculateLandedCost({
      supplierUnitPrice: '1.0000',
      quantity: 1,
      components: [
        component({ code: 'ZZZ', sortOrder: 1, allocation: 'per_unit', value: '1.0000' }),
        component({ code: 'AAA', sortOrder: 5, allocation: 'per_unit', value: '1.0000' }),
        component({ code: 'BBB', sortOrder: 1, allocation: 'per_unit', value: '1.0000' }),
      ],
    });

    expect(result.components.map((c) => c.code)).toEqual(['BBB', 'ZZZ', 'AAA']);
  });

  it('rejects a quantity below 1', () => {
    expect(() =>
      calculateLandedCost({ supplierUnitPrice: '1.0000', quantity: 0, components: [] }),
    ).toThrow(/at least 1/);

    expect(() =>
      calculateLandedCost({ supplierUnitPrice: '1.0000', quantity: 1.5, components: [] }),
    ).toThrow(/whole quantity/);
  });

  it('supports a negative component for a supplier rebate', () => {
    const result = calculateLandedCost({
      supplierUnitPrice: '10.0000',
      quantity: 100,
      components: [component({ allocation: 'per_unit', value: '-0.5000', code: 'REBATE' })],
    });

    expect(result.landedUnitCost).toBe('9.5000');
  });
});

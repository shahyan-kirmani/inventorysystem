import { describe, expect, it } from 'vitest';
import { calculateReorder, type ReorderInputs } from './reorder';

const inputs = (overrides: Partial<ReorderInputs> = {}): ReorderInputs => ({
  unitsSoldInWindow: 60,
  demandWindowDays: 30,
  leadTimeDays: 14,
  safetyStockDays: 7,
  reviewPeriodDays: 30,
  onHand: 100,
  reserved: 0,
  inTransit: 0,
  reorderPointOverride: null,
  minOrderQty: 1,
  ...overrides,
});

describe('reorder maths', () => {
  it('derives the reorder point from demand over lead time plus safety stock', () => {
    // 60 units over 30 days = 2/day. Lead time 14 -> 28. Safety 7 -> 14. Point 42.
    const result = calculateReorder(inputs());

    expect(result.avgDailySales).toBe('2.0000');
    expect(result.demandOverLeadTime).toBe(28);
    expect(result.safetyStock).toBe(14);
    expect(result.reorderPoint).toBe(42);
    expect(result.reorderPointIsOverride).toBe(false);
  });

  it('uses projected stock, not on-hand, to decide whether to reorder', () => {
    // on_hand 30 alone is below the point of 42...
    const withoutIncoming = calculateReorder(inputs({ onHand: 30 }));
    expect(withoutIncoming.projected).toBe(30);
    expect(withoutIncoming.belowReorderPoint).toBe(true);

    // ...but 50 already in transit means nothing needs ordering.
    const withIncoming = calculateReorder(inputs({ onHand: 30, inTransit: 50 }));
    expect(withIncoming.projected).toBe(80);
    expect(withIncoming.belowReorderPoint).toBe(false);
  });

  it('counts reserved stock against the projection', () => {
    const result = calculateReorder(inputs({ onHand: 50, reserved: 20 }));

    expect(result.available).toBe(30);
    expect(result.projected).toBe(30);
    expect(result.belowReorderPoint).toBe(true);
    expect(result.shortfall).toBe(12); // 42 - 30
  });

  it('suggests enough to cover the reorder point plus the review period', () => {
    // Point 42, review demand 60, target 102, projected 30 -> order 72.
    const result = calculateReorder(inputs({ onHand: 30 }));
    expect(result.suggestedOrderQty).toBe(72);
  });

  it('honours an explicit reorder point over the derived one', () => {
    const result = calculateReorder(inputs({ onHand: 100, reorderPointOverride: 150 }));

    expect(result.reorderPoint).toBe(150);
    expect(result.reorderPointIsOverride).toBe(true);
    expect(result.belowReorderPoint).toBe(true);
  });

  it('rounds partial units up, because ordering 4.2 means ordering 5', () => {
    // 10 units over 30 days = 0.3333/day; lead time 14 -> 4.67 -> 5.
    const result = calculateReorder(
      inputs({ unitsSoldInWindow: 10, leadTimeDays: 14, safetyStockDays: 0 }),
    );
    expect(result.demandOverLeadTime).toBe(5);
  });

  it('respects a minimum order quantity', () => {
    // 30 units over 30 days = 1/day; lead time 14 + safety 7 = a point of 21.
    // Projected 20 is below it, and the shortfall of 1 is rounded up to the
    // supplier's minimum of 50 rather than ordering a single unit.
    const result = calculateReorder(
      inputs({ onHand: 20, unitsSoldInWindow: 30, reviewPeriodDays: 0, minOrderQty: 50 }),
    );

    expect(result.reorderPoint).toBe(21);
    expect(result.belowReorderPoint).toBe(true);
    expect(result.suggestedOrderQty).toBe(50);
  });

  it('suggests nothing when stock is comfortably above the point', () => {
    const result = calculateReorder(inputs({ onHand: 500 }));

    expect(result.belowReorderPoint).toBe(false);
    expect(result.shortfall).toBe(0);
    expect(result.suggestedOrderQty).toBe(0);
  });

  it('handles a variant that has never sold', () => {
    const result = calculateReorder(inputs({ unitsSoldInWindow: 0, onHand: 0 }));

    expect(result.avgDailySales).toBe('0.0000');
    expect(result.reorderPoint).toBe(0);
    // Projected 0 is not above a point of 0, so it is flagged...
    expect(result.belowReorderPoint).toBe(true);
    // ...but there is no demand to order against.
    expect(result.suggestedOrderQty).toBe(0);
    expect(result.daysOfCover).toBeNull();
  });

  it('reports days of cover at the current rate', () => {
    const result = calculateReorder(inputs({ onHand: 100 })); // 2/day
    expect(result.daysOfCover).toBe('50.0');
  });

  it('never divides by a zero window', () => {
    const result = calculateReorder(inputs({ demandWindowDays: 0 }));
    expect(result.avgDailySales).not.toBe('Infinity');
    expect(Number(result.avgDailySales)).toBeGreaterThan(0);
  });

  it('echoes every input so the screen can show the working', () => {
    const result = calculateReorder(inputs());

    expect(result).toMatchObject({
      unitsSoldInWindow: 60,
      demandWindowDays: 30,
      leadTimeDays: 14,
      safetyStockDays: 7,
      reviewPeriodDays: 30,
      onHand: 100,
      reserved: 0,
      inTransit: 0,
    });
  });
});

import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { ROLES } from '@inventory/shared';
import { db } from '../../db/client';
import { stockItems, stockLedger } from '../../db/schema/index';
import { closeApp, createUser, getApp, idemKey, type TestUser } from '../../../test/helpers';
import { applyMovements } from './stock-movement.service';
import * as repo from './repo';

let admin: TestUser;
let warehouseId: number;
let otherWarehouseId: number;
let variantId: number;
let secondVariantId: number;

/**
 * Fresh catalog per test — the harness truncates everything in beforeEach, so
 * ids are recreated rather than reused across tests.
 */
beforeEach(async () => {
  admin = await createUser([ROLES.ADMIN]);
  const app = await getApp();

  const makeWarehouse = async (code: string, name: string) => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/catalog/warehouses',
      headers: { ...admin.auth, 'idempotency-key': idemKey() },
      payload: { code, name },
    });
    return res.json().id as number;
  };

  warehouseId = await makeWarehouse('MAIN', 'Main');
  otherWarehouseId = await makeWarehouse('OVER', 'Overflow');

  const product = await app.inject({
    method: 'POST',
    url: '/api/catalog/products',
    headers: { ...admin.auth, 'idempotency-key': idemKey() },
    payload: {
      name: 'Merino Wool Socks',
      skuPrefix: 'SOCKS',
      variants: [{ attributes: { Colour: 'Red' } }, { attributes: { Colour: 'Blue' } }],
    },
  });

  const variants = product.json().variants as { id: number }[];
  variantId = variants[0]!.id;
  secondVariantId = variants[1]!.id;
});

async function post(url: string, payload: unknown, user: TestUser = admin) {
  const app = await getApp();
  return app.inject({
    method: 'POST',
    url,
    headers: { ...user.auth, 'idempotency-key': idemKey() },
    payload: payload as never,
  });
}

async function get(url: string, user: TestUser = admin) {
  const app = await getApp();
  return app.inject({ method: 'GET', url, headers: user.auth });
}

async function stockOf(variant = variantId, warehouse = warehouseId) {
  const rows = await db
    .select()
    .from(stockItems)
    .where(and(eq(stockItems.variantId, variant), eq(stockItems.warehouseId, warehouse)));
  return rows[0] ?? null;
}

async function ledgerOf(variant = variantId) {
  return db
    .select()
    .from(stockLedger)
    .where(eq(stockLedger.variantId, variant))
    .orderBy(stockLedger.id);
}

async function receive(qty: number, unitCost: string, warehouse = warehouseId) {
  return post('/api/inventory/receipts', {
    warehouseId: warehouse,
    lines: [{ variantId, qty, unitCost }],
  });
}

/* ============================================================================
 * Phase 2 acceptance criteria. All four must pass.
 * ========================================================================== */

describe('ACCEPTANCE 1: weighted average cost on receipts', () => {
  afterAll(closeApp);

  it('receive 10 @ 4.00 then 10 @ 6.00 gives on_hand 20 and avg exactly 5.0000', async () => {
    expect((await receive(10, '4.0000')).statusCode).toBe(201);
    expect((await receive(10, '6.0000')).statusCode).toBe(201);

    const stock = await stockOf();
    expect(stock!.onHand).toBe(20);
    expect(stock!.avgUnitCost).toBe('5.0000');
  });

  it('records the running average on every ledger row', async () => {
    await receive(10, '4.0000');
    await receive(10, '6.0000');

    const entries = await ledgerOf();
    expect(entries.map((e) => e.avgUnitCostAfter)).toEqual(['4.0000', '5.0000']);
    expect(entries.map((e) => e.unitCost)).toEqual(['4.0000', '6.0000']);
    expect(entries.map((e) => e.onHandAfter)).toEqual([10, 20]);
  });

  it('does not move the average on a sale, only on receipts', async () => {
    await receive(10, '4.0000');

    await db.transaction(async (tx) => {
      await applyMovements(tx, [
        { variantId, warehouseId, type: 'sale', qtyDelta: -4, refType: 'test' },
      ]);
    });

    const stock = await stockOf();
    expect(stock!.onHand).toBe(6);
    expect(stock!.avgUnitCost).toBe('4.0000');
  });

  it('handles a third receipt at a different cost without drifting', async () => {
    await receive(10, '4.0000'); // avg 4.0000
    await receive(10, '6.0000'); // avg 5.0000
    await receive(20, '8.0000'); // (20*5 + 20*8) / 40 = 6.5000

    const stock = await stockOf();
    expect(stock!.onHand).toBe(40);
    expect(stock!.avgUnitCost).toBe('6.5000');
  });
});

describe('ACCEPTANCE 2: concurrent adjustments', () => {
  afterAll(closeApp);

  it('two concurrent adjustments produce a correct total and exactly two ledger rows', async () => {
    await receive(100, '5.0000');

    // Genuinely parallel. Single-fork Vitest limits workers, not concurrent
    // queries inside one test — this is what proves the row lock works.
    const [a, b] = await Promise.all([
      post('/api/inventory/adjustments', {
        warehouseId,
        lines: [{ variantId, qtyDelta: -30 }],
        reason: 'stocktake shrinkage A',
      }),
      post('/api/inventory/adjustments', {
        warehouseId,
        lines: [{ variantId, qtyDelta: -20 }],
        reason: 'stocktake shrinkage B',
      }),
    ]);

    expect(a.statusCode).toBe(201);
    expect(b.statusCode).toBe(201);

    const stock = await stockOf();
    expect(stock!.onHand).toBe(50); // 100 - 30 - 20, no lost update

    const adjustments = (await ledgerOf()).filter((e) => e.movementType === 'adjustment');
    expect(adjustments).toHaveLength(2);

    // The snapshots must form a chain: one row ends at 70, the other at 50.
    expect(adjustments.map((e) => e.onHandAfter).sort((x, y) => x - y)).toEqual([50, 70]);
  });

  it('ten concurrent decrements of 1 leave exactly ten ledger rows and the right total', async () => {
    await receive(100, '5.0000');

    const results = await Promise.all(
      Array.from({ length: 10 }, (_, i) =>
        post('/api/inventory/adjustments', {
          warehouseId,
          lines: [{ variantId, qtyDelta: -1 }],
          reason: `concurrent decrement ${i}`,
        }),
      ),
    );

    expect(results.every((r) => r.statusCode === 201)).toBe(true);

    const stock = await stockOf();
    expect(stock!.onHand).toBe(90);

    const adjustments = (await ledgerOf()).filter((e) => e.movementType === 'adjustment');
    expect(adjustments).toHaveLength(10);

    // Every snapshot is distinct: no two transactions saw the same starting state.
    expect(new Set(adjustments.map((e) => e.onHandAfter)).size).toBe(10);
  });

  it('concurrent oversells cannot drive on_hand below zero', async () => {
    await receive(10, '5.0000');

    // Five parallel attempts to take 4 each: only two can fit inside 10.
    const results = await Promise.all(
      Array.from({ length: 5 }, (_, i) =>
        post('/api/inventory/adjustments', {
          warehouseId,
          lines: [{ variantId, qtyDelta: -4 }],
          reason: `oversell attempt ${i}`,
        }),
      ),
    );

    const accepted = results.filter((r) => r.statusCode === 201);
    const rejected = results.filter((r) => r.statusCode === 422);

    expect(accepted).toHaveLength(2);
    expect(rejected).toHaveLength(3);
    expect(rejected.every((r) => r.json().error.code === 'INSUFFICIENT_STOCK')).toBe(true);

    const stock = await stockOf();
    expect(stock!.onHand).toBe(2);
    expect(stock!.onHand).toBeGreaterThanOrEqual(0);

    const adjustments = (await ledgerOf()).filter((e) => e.movementType === 'adjustment');
    expect(adjustments).toHaveLength(2); // rejected attempts wrote nothing
  });
});

describe('ACCEPTANCE 3: reserving more than available', () => {
  afterAll(closeApp);

  it('throws InsufficientStockError and writes no ledger rows', async () => {
    await receive(5, '5.0000');

    const before = await ledgerOf();

    const res = await post('/api/inventory/reservations', {
      variantId,
      warehouseId,
      qty: 6,
      refType: 'order_line',
      refId: '1',
    });

    expect(res.statusCode).toBe(422);
    expect(res.json().error.code).toBe('INSUFFICIENT_STOCK');
    expect(res.json().error.details).toMatchObject({ requested: 6, available: 5 });

    const after = await ledgerOf();
    expect(after).toHaveLength(before.length);
    expect(after.some((e) => e.movementType === 'reservation')).toBe(false);

    const stock = await stockOf();
    expect(stock!.reserved).toBe(0);
    expect(stock!.onHand).toBe(5);
  });

  it('allows reserving exactly what is available', async () => {
    await receive(5, '5.0000');

    const res = await post('/api/inventory/reservations', {
      variantId,
      warehouseId,
      qty: 5,
      refType: 'order_line',
      refId: '1',
    });

    expect(res.statusCode).toBe(201);
    const stock = await stockOf();
    expect(stock!.reserved).toBe(5);
    expect(stock!.onHand).toBe(5); // reserving never moves on_hand
  });

  it('rejects a second reservation that would exceed what is left', async () => {
    await receive(5, '5.0000');

    await post('/api/inventory/reservations', {
      variantId,
      warehouseId,
      qty: 3,
      refType: 'order_line',
      refId: '1',
    });

    const res = await post('/api/inventory/reservations', {
      variantId,
      warehouseId,
      qty: 3,
      refType: 'order_line',
      refId: '2',
    });

    expect(res.statusCode).toBe(422);
    expect(res.json().error.details).toMatchObject({ available: 2 });
  });

  it('rejects the whole batch when only one line is short, leaving no ledger rows', async () => {
    await receive(10, '5.0000');

    const res = await post('/api/inventory/adjustments', {
      warehouseId,
      lines: [
        { variantId, qtyDelta: -5 }, // fine on its own
        { variantId: secondVariantId, qtyDelta: -1 }, // no stock at all
      ],
      reason: 'partially impossible batch',
    });

    expect(res.statusCode).toBe(422);

    // Validate ALL before applying ANY: the good line must not have landed.
    const stock = await stockOf();
    expect(stock!.onHand).toBe(10);
    expect((await ledgerOf()).filter((e) => e.movementType === 'adjustment')).toHaveLength(0);
    expect(await ledgerOf(secondVariantId)).toHaveLength(0);
  });
});

describe('ACCEPTANCE 4: the ledger re-sums to stock_items', () => {
  afterAll(closeApp);

  it('summing qty_delta for a variant equals stock_items.on_hand', async () => {
    await receive(10, '4.0000');
    await receive(15, '6.0000');
    await post('/api/inventory/adjustments', {
      warehouseId,
      lines: [{ variantId, qtyDelta: -3 }],
      reason: 'damaged in the aisle',
    });
    await post('/api/inventory/reservations', {
      variantId,
      warehouseId,
      qty: 4,
      refType: 'order_line',
      refId: '1',
    });

    const sums = await repo.sumLedger(variantId, warehouseId);
    const stock = await stockOf();

    expect(sums.qty).toBe(stock!.onHand);
    expect(sums.qty).toBe(22); // 10 + 15 - 3
    expect(sums.reserved).toBe(stock!.reserved);
    expect(sums.reserved).toBe(4);
  });

  it('still reconciles after a transfer moves stock between warehouses', async () => {
    await receive(20, '5.0000');

    const res = await post('/api/inventory/transfers', {
      fromWarehouseId: warehouseId,
      toWarehouseId: otherWarehouseId,
      lines: [{ variantId, qty: 8 }],
      reason: 'rebalancing to overflow',
    });
    expect(res.statusCode).toBe(201);

    const source = await repo.sumLedger(variantId, warehouseId);
    const destination = await repo.sumLedger(variantId, otherWarehouseId);

    expect(source.qty).toBe(12);
    expect(destination.qty).toBe(8);
    expect(source.qty).toBe((await stockOf())!.onHand);
    expect(destination.qty).toBe((await stockOf(variantId, otherWarehouseId))!.onHand);
  });

  it('the reconciliation endpoint reports no drift across every movement type', async () => {
    await receive(30, '5.0000');
    await post('/api/inventory/adjustments', {
      warehouseId,
      lines: [{ variantId, qtyDelta: -2 }],
      reason: 'shrinkage',
    });
    await post('/api/inventory/reservations', {
      variantId,
      warehouseId,
      qty: 5,
      refType: 'order_line',
      refId: '1',
    });
    await post('/api/inventory/transfers', {
      fromWarehouseId: warehouseId,
      toWarehouseId: otherWarehouseId,
      lines: [{ variantId, qty: 10 }],
      reason: 'rebalancing',
    });

    const res = await get('/api/inventory/reconcile');
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ok: true, drift: [] });
  });

  it('detects drift when stock_items is corrupted behind the ledger', async () => {
    await receive(10, '5.0000');

    // Deliberate corruption — exactly what the phase 11 nightly job must catch.
    await db
      .update(stockItems)
      .set({ onHand: 999 })
      .where(and(eq(stockItems.variantId, variantId), eq(stockItems.warehouseId, warehouseId)));

    const res = await get('/api/inventory/reconcile');
    expect(res.json().ok).toBe(false);
    expect(res.json().drift).toHaveLength(1);
    expect(res.json().drift[0]).toMatchObject({ onHand: 999, ledgerQty: 10 });
  });
});

/* ============================================================================
 * Supporting behaviour
 * ========================================================================== */

describe('applyMovements: locking and ordering', () => {
  afterAll(closeApp);

  it('locks rows in ascending (variantId, warehouseId) order regardless of input order', async () => {
    // Deliberately reversed input; ledger rows must come back in lock order.
    const result = await db.transaction(async (tx) =>
      applyMovements(tx, [
        { variantId: secondVariantId, warehouseId: otherWarehouseId, type: 'receipt', qtyDelta: 1, unitCost: '1.0000' },
        { variantId: secondVariantId, warehouseId, type: 'receipt', qtyDelta: 1, unitCost: '1.0000' },
        { variantId, warehouseId: otherWarehouseId, type: 'receipt', qtyDelta: 1, unitCost: '1.0000' },
        { variantId, warehouseId, type: 'receipt', qtyDelta: 1, unitCost: '1.0000' },
      ]),
    );

    const order = result.entries.map((e) => [e.variantId, e.warehouseId]);
    const sorted = [...order].sort((a, b) => a[0]! - b[0]! || a[1]! - b[1]!);
    expect(order).toEqual(sorted);
  });

  it('groups a batch under one correlation id', async () => {
    const result = await db.transaction(async (tx) =>
      applyMovements(tx, [
        { variantId, warehouseId, type: 'receipt', qtyDelta: 5, unitCost: '2.0000' },
        { variantId: secondVariantId, warehouseId, type: 'receipt', qtyDelta: 5, unitCost: '3.0000' },
      ]),
    );

    expect(new Set(result.entries.map((e) => e.correlationId)).size).toBe(1);
    expect(result.entries[0]!.correlationId).toBe(result.correlationId);
  });

  it('applies several movements to the same row cumulatively', async () => {
    const result = await db.transaction(async (tx) =>
      applyMovements(tx, [
        { variantId, warehouseId, type: 'receipt', qtyDelta: 10, unitCost: '4.0000' },
        { variantId, warehouseId, type: 'receipt', qtyDelta: 10, unitCost: '6.0000' },
        { variantId, warehouseId, type: 'sale', qtyDelta: -5 },
      ]),
    );

    expect(result.entries.map((e) => e.onHandAfter)).toEqual([10, 20, 15]);
    expect(result.entries.map((e) => e.avgUnitCostAfter)).toEqual([
      '4.0000',
      '5.0000',
      '5.0000',
    ]);
    expect((await stockOf())!.onHand).toBe(15);
  });

  it('rejects a batch whose cumulative effect is impossible, even if each step looks fine', async () => {
    await receive(10, '5.0000');

    await expect(
      db.transaction(async (tx) =>
        applyMovements(tx, [
          { variantId, warehouseId, type: 'sale', qtyDelta: -6 },
          { variantId, warehouseId, type: 'sale', qtyDelta: -6 },
        ]),
      ),
    ).rejects.toMatchObject({ code: 'INSUFFICIENT_STOCK' });

    expect((await stockOf())!.onHand).toBe(10);
  });

  it('enforces reserved <= on_hand when on_hand falls', async () => {
    await receive(10, '5.0000');
    await post('/api/inventory/reservations', {
      variantId,
      warehouseId,
      qty: 8,
      refType: 'order_line',
      refId: '1',
    });

    // Only 2 are unreserved, so writing off 3 would leave reserved > on_hand.
    const res = await post('/api/inventory/adjustments', {
      warehouseId,
      lines: [{ variantId, qtyDelta: -3 }],
      reason: 'write-off that would strand a reservation',
    });

    expect(res.statusCode).toBe(422);
    expect((await stockOf())!.onHand).toBe(10);
  });

  it('creates the stock_items row on first movement into a new warehouse', async () => {
    expect(await stockOf(variantId, otherWarehouseId)).toBeNull();

    await receive(5, '5.0000', otherWarehouseId);

    const stock = await stockOf(variantId, otherWarehouseId);
    expect(stock!.onHand).toBe(5);
    expect(stock!.avgUnitCost).toBe('5.0000');
  });
});

describe('adjustments, receipts and transfers', () => {
  afterAll(closeApp);

  it('requires a reason on an adjustment', async () => {
    const res = await post('/api/inventory/adjustments', {
      warehouseId,
      lines: [{ variantId, qtyDelta: 5 }],
    });

    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe('VALIDATION_FAILED');
  });

  it('rejects a zero-quantity adjustment line', async () => {
    const res = await post('/api/inventory/adjustments', {
      warehouseId,
      lines: [{ variantId, qtyDelta: 0 }],
      reason: 'no-op',
    });

    expect(res.statusCode).toBe(400);
  });

  it('carries the source average cost onto the destination warehouse', async () => {
    await receive(10, '7.0000');

    await post('/api/inventory/transfers', {
      fromWarehouseId: warehouseId,
      toWarehouseId: otherWarehouseId,
      lines: [{ variantId, qty: 4 }],
      reason: 'rebalancing',
    });

    const source = await stockOf();
    const destination = await stockOf(variantId, otherWarehouseId);

    expect(source!.onHand).toBe(6);
    expect(source!.avgUnitCost).toBe('7.0000');
    // Value moves with the units instead of being invented or destroyed.
    expect(destination!.onHand).toBe(4);
    expect(destination!.avgUnitCost).toBe('7.0000');
  });

  it('blends the average when transferring into a warehouse that already holds stock', async () => {
    await receive(10, '10.0000', otherWarehouseId); // destination starts at 10.0000
    await receive(10, '2.0000', warehouseId); // source at 2.0000

    await post('/api/inventory/transfers', {
      fromWarehouseId: warehouseId,
      toWarehouseId: otherWarehouseId,
      lines: [{ variantId, qty: 10 }],
      reason: 'consolidating',
    });

    const destination = await stockOf(variantId, otherWarehouseId);
    expect(destination!.onHand).toBe(20);
    expect(destination!.avgUnitCost).toBe('6.0000'); // (10*10 + 10*2) / 20
  });

  it('refuses to transfer more than the source holds and moves nothing', async () => {
    await receive(5, '5.0000');

    const res = await post('/api/inventory/transfers', {
      fromWarehouseId: warehouseId,
      toWarehouseId: otherWarehouseId,
      lines: [{ variantId, qty: 6 }],
      reason: 'too much',
    });

    expect(res.statusCode).toBe(422);
    expect((await stockOf())!.onHand).toBe(5);
    expect(await stockOf(variantId, otherWarehouseId)).toBeNull();
  });

  it('rejects a transfer to the same warehouse', async () => {
    const res = await post('/api/inventory/transfers', {
      fromWarehouseId: warehouseId,
      toWarehouseId: warehouseId,
      lines: [{ variantId, qty: 1 }],
      reason: 'nonsense',
    });

    expect(res.statusCode).toBe(400);
  });

  it('refuses to move stock for an archived variant', async () => {
    await post(`/api/catalog/variants/${variantId}/archive`, {});

    const res = await receive(5, '5.0000');
    expect(res.statusCode).toBe(400);
    expect(res.json().error.message).toContain('archived variant');
  });

  it('writes an audit row naming the actor for every stock mutation', async () => {
    await receive(10, '5.0000');

    const res = await get('/api/admin/audit-logs?entityType=stock_receipt');
    expect(res.json().data).toHaveLength(1);
    expect(res.json().data[0].userId).toBe(admin.id);
    expect(res.json().data[0].action).toBe('execute');
  });

  it('replays a receipt rather than receiving twice', async () => {
    const app = await getApp();
    const key = idemKey();
    const payload = { warehouseId, lines: [{ variantId, qty: 10, unitCost: '5.0000' }] };

    const first = await app.inject({
      method: 'POST',
      url: '/api/inventory/receipts',
      headers: { ...admin.auth, 'idempotency-key': key },
      payload,
    });
    const second = await app.inject({
      method: 'POST',
      url: '/api/inventory/receipts',
      headers: { ...admin.auth, 'idempotency-key': key },
      payload,
    });

    expect(first.statusCode).toBe(201);
    expect(second.headers['idempotent-replay']).toBe('true');
    expect((await stockOf())!.onHand).toBe(10); // not 20
  });
});

describe('reservations', () => {
  afterAll(closeApp);

  it('releases a reservation back into available stock', async () => {
    await receive(10, '5.0000');
    const created = await post('/api/inventory/reservations', {
      variantId,
      warehouseId,
      qty: 6,
      refType: 'order_line',
      refId: '1',
    });
    const reservationId = created.json().reservation.id;

    const released = await post(`/api/inventory/reservations/${reservationId}/release`, {
      qty: 4,
      reason: 'customer reduced the order',
    });

    expect(released.statusCode).toBe(200);
    expect(released.json().reservation.status).toBe('partially_released');

    const stock = await stockOf();
    expect(stock!.reserved).toBe(2);
    expect(stock!.onHand).toBe(10);
  });

  it('closes the reservation once everything is released', async () => {
    await receive(10, '5.0000');
    const created = await post('/api/inventory/reservations', {
      variantId,
      warehouseId,
      qty: 6,
      refType: 'order_line',
      refId: '1',
    });
    const reservationId = created.json().reservation.id;

    const released = await post(`/api/inventory/reservations/${reservationId}/release`, {});

    expect(released.json().reservation.status).toBe('released');
    expect(released.json().reservation.closedAt).not.toBeNull();
    expect((await stockOf())!.reserved).toBe(0);
  });

  it('writes an audit row for reserving and for releasing (hard rule 6)', async () => {
    await receive(10, '5.0000');

    const created = await post('/api/inventory/reservations', {
      variantId,
      warehouseId,
      qty: 6,
      refType: 'order_line',
      refId: '1',
    });
    expect(created.statusCode).toBe(201);

    const afterReserve = await get('/api/admin/audit-logs?entityType=stock_reservation');
    expect(afterReserve.json().meta.total).toBe(1);
    expect(afterReserve.json().data[0]).toMatchObject({
      action: 'create',
      userId: admin.id,
    });
    expect(afterReserve.json().data[0].after).toMatchObject({ qty: 6 });

    await post(`/api/inventory/reservations/${created.json().reservation.id}/release`, {
      qty: 2,
      reason: 'customer reduced the order',
    });

    const afterRelease = await get('/api/admin/audit-logs?entityType=stock_reservation');
    expect(afterRelease.json().meta.total).toBe(2);

    const release = afterRelease.json().data[0];
    expect(release.action).toBe('execute');
    // before/after make the change legible without reading the ledger.
    expect(release.before).toMatchObject({ qtyReleased: 0, status: 'active' });
    expect(release.after).toMatchObject({
      qtyReleased: 2,
      releasedNow: 2,
      status: 'partially_released',
    });
  });

  it('refuses to release more than is outstanding', async () => {
    await receive(10, '5.0000');
    const created = await post('/api/inventory/reservations', {
      variantId,
      warehouseId,
      qty: 3,
      refType: 'order_line',
      refId: '1',
    });

    const res = await post(
      `/api/inventory/reservations/${created.json().reservation.id}/release`,
      { qty: 4 },
    );

    expect(res.statusCode).toBe(400);
    expect((await stockOf())!.reserved).toBe(3);
  });
});

describe('ledger viewer', () => {
  afterAll(closeApp);

  it('filters by variant, movement type and correlation id', async () => {
    await receive(10, '5.0000');
    const adjustment = await post('/api/inventory/adjustments', {
      warehouseId,
      lines: [{ variantId, qtyDelta: -2 }],
      reason: 'shrinkage',
    });
    const correlationId = adjustment.json().correlationId;

    const all = await get(`/api/inventory/ledger?variantId=${variantId}`);
    expect(all.json().meta.total).toBe(2);

    const receipts = await get(`/api/inventory/ledger?movementType=receipt`);
    expect(receipts.json().meta.total).toBe(1);

    const byCorrelation = await get(`/api/inventory/ledger?correlationId=${correlationId}`);
    expect(byCorrelation.json().meta.total).toBe(1);
    expect(byCorrelation.json().data[0].movementType).toBe('adjustment');
    expect(byCorrelation.json().data[0].reason).toBe('shrinkage');
  });

  it('joins the sku, product name, warehouse code and actor onto each row', async () => {
    await receive(10, '5.0000');

    const res = await get(`/api/inventory/ledger?variantId=${variantId}`);
    const row = res.json().data[0];

    expect(row.sku).toBe('SOCKS-RED');
    expect(row.productName).toBe('Merino Wool Socks');
    expect(row.warehouseCode).toBe('MAIN');
    expect(row.userName).toBe('Test User');
  });

  it('reports stock levels with available and projected derived correctly', async () => {
    await receive(10, '5.0000');
    await post('/api/inventory/reservations', {
      variantId,
      warehouseId,
      qty: 3,
      refType: 'order_line',
      refId: '1',
    });

    const res = await get(`/api/inventory/stock?variantId=${variantId}`);
    const row = res.json().data[0];

    expect(row.onHand).toBe(10);
    expect(row.reserved).toBe(3);
    expect(row.available).toBe(7);
    expect(row.projected).toBe(7);
    expect(row.stockValue).toBe('50.0000');
  });

  it('denies stock writes to a finance user but allows reads', async () => {
    const finance = await createUser([ROLES.FINANCE]);

    expect((await get('/api/inventory/stock', finance)).statusCode).toBe(200);

    const res = await post(
      '/api/inventory/adjustments',
      { warehouseId, lines: [{ variantId, qtyDelta: 1 }], reason: 'not allowed' },
      finance,
    );
    expect(res.statusCode).toBe(403);
  });
});

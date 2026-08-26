import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { ROLES } from '@inventory/shared';
import { db } from '../../db/client';
import { stockItems, stockLedger } from '../../db/schema/index';
import { closeApp, createUser, getApp, idemKey, type TestUser } from '../../../test/helpers';

let admin: TestUser;
let platformId: number;
let warehouseId: number;
let otherWarehouseId: number;
let variantId: number;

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

async function stockOf(warehouse = warehouseId) {
  const rows = await db
    .select()
    .from(stockItems)
    .where(and(eq(stockItems.variantId, variantId), eq(stockItems.warehouseId, warehouse)));
  return rows[0] ?? null;
}

async function ledger() {
  return db
    .select()
    .from(stockLedger)
    .where(eq(stockLedger.variantId, variantId))
    .orderBy(stockLedger.id);
}

async function receive(qty: number, unitCost = '5.0000') {
  return post('/api/inventory/receipts', {
    warehouseId,
    lines: [{ variantId, qty, unitCost }],
  });
}

async function confirmedOrder(qty = 5) {
  const res = await post('/api/orders', {
    platformId,
    warehouseId,
    lines: [{ variantId, qtyOrdered: qty, unitPrice: '20.0000' }],
    confirm: true,
  });
  expect(res.statusCode, JSON.stringify(res.json())).toBe(201);
  return res.json();
}

/** A confirmed order with `dispatched` of `ordered` units already shipped. */
async function dispatchedOrder(ordered = 5, dispatched = 5) {
  const order = await confirmedOrder(ordered);
  await post(`/api/orders/${order.id}/shipments`, {
    lines: [{ orderLineId: order.lines[0].id, qty: dispatched }],
  });
  return order;
}

beforeEach(async () => {
  admin = await createUser([ROLES.ADMIN]);

  const warehouse = await post('/api/catalog/warehouses', { code: 'MAIN', name: 'Main' });
  warehouseId = warehouse.json().id;
  const other = await post('/api/catalog/warehouses', { code: 'RETURNS', name: 'Returns bay' });
  otherWarehouseId = other.json().id;

  const platform = await post('/api/sales/platforms', { code: 'TIKTOK', name: 'TikTok Shop' });
  platformId = platform.json().id;

  const product = await post('/api/catalog/products', {
    name: 'Merino Wool Socks',
    skuPrefix: 'SOCKS',
  });
  variantId = product.json().variants[0].id;
});

/**
 * Phase 7 acceptance criteria, verbatim.
 */
describe('ACCEPTANCE 7: cancellations and returns', () => {
  afterAll(closeApp);

  it('cancelling 2 of 5 reserved releases exactly 2, with a release ledger row', async () => {
    await receive(20);
    const order = await confirmedOrder(5);
    expect((await stockOf())!.reserved).toBe(5);

    const res = await post(`/api/orders/${order.id}/cancel-lines`, {
      lines: [{ orderLineId: order.lines[0].id, qty: 2 }],
      reason: 'customer reduced the order',
    });

    expect(res.statusCode).toBe(200);
    expect(res.json().lines[0]).toMatchObject({
      qtyOrdered: 5,
      qtyCancelled: 2,
      qtyReserved: 3,
      qtyOutstanding: 3,
    });

    const stock = await stockOf();
    expect(stock!.reserved).toBe(3); // exactly 2 released
    expect(stock!.onHand).toBe(20); // untouched

    const releases = (await ledger()).filter((e) => e.movementType === 'release');
    expect(releases).toHaveLength(1);
    expect(releases[0]).toMatchObject({
      qtyDelta: 0,
      reservedDelta: -2,
      reservedAfter: 3,
      refType: 'order_line',
      refId: String(order.lines[0].id),
    });
  });

  it('returning 1 dispatched sellable unit increases on_hand by 1, ref pointing at the order line', async () => {
    await receive(20);
    const order = await dispatchedOrder(5, 5);

    const afterDispatch = await stockOf();
    expect(afterDispatch!.onHand).toBe(15);

    const res = await post(`/api/orders/${order.id}/returns`, {
      reason: 'did not fit',
      lines: [{ orderLineId: order.lines[0].id, qty: 1, condition: 'sellable' }],
    });

    expect(res.statusCode).toBe(201);
    expect(res.json().rmaNumber).toMatch(/^RMA-\d{4}-00001$/);
    expect(res.json().totalRestocked).toBe(1);

    const stock = await stockOf();
    expect(stock!.onHand).toBe(16); // +1

    const returnRows = (await ledger()).filter((e) => e.movementType === 'return');
    expect(returnRows).toHaveLength(1);
    expect(returnRows[0]).toMatchObject({
      qtyDelta: 1,
      onHandAfter: 16,
      refType: 'order_line',
      // The ref points at the ORIGINAL order line that was sold.
      refId: String(order.lines[0].id),
    });
  });

  it('returning more than dispatched is rejected', async () => {
    await receive(20);
    const order = await dispatchedOrder(5, 3); // only 3 shipped

    const res = await post(`/api/orders/${order.id}/returns`, {
      reason: 'too many',
      lines: [{ orderLineId: order.lines[0].id, qty: 4, condition: 'sellable' }],
    });

    expect(res.statusCode).toBe(400);
    expect(res.json().error.message).toContain('only 3 of that line has been dispatched');

    // Nothing moved.
    expect((await stockOf())!.onHand).toBe(17);
    expect((await ledger()).filter((e) => e.movementType === 'return')).toHaveLength(0);
  });

  it('cancelling an already-dispatched quantity is rejected', async () => {
    await receive(20);
    const order = await dispatchedOrder(5, 3); // 3 shipped, 2 still reserved

    // Only the 2 that have not shipped can be cancelled.
    const res = await post(`/api/orders/${order.id}/cancel-lines`, {
      lines: [{ orderLineId: order.lines[0].id, qty: 3 }],
      reason: 'trying to cancel shipped units',
    });

    expect(res.statusCode).toBe(400);
    expect(res.json().error.message).toContain('only 2 is still cancellable');
    expect(res.json().error.message).toContain('3 already dispatched');
    expect(res.json().error.details).toMatchObject({ cancellable: 2, qtyDispatched: 3 });

    // Cancelling exactly the 2 that are left works.
    const ok = await post(`/api/orders/${order.id}/cancel-lines`, {
      lines: [{ orderLineId: order.lines[0].id, qty: 2 }],
      reason: 'customer cancelled the balance',
    });
    expect(ok.statusCode).toBe(200);
    expect((await stockOf())!.reserved).toBe(0);
  });
});

describe('condition grading', () => {
  afterAll(closeApp);

  it('writes a damaged return off, leaving no net on-hand change', async () => {
    await receive(20);
    const order = await dispatchedOrder(5, 5);
    expect((await stockOf())!.onHand).toBe(15);

    const res = await post(`/api/orders/${order.id}/returns`, {
      reason: 'arrived torn',
      lines: [{ orderLineId: order.lines[0].id, qty: 2, condition: 'damaged' }],
    });

    expect(res.statusCode).toBe(201);
    expect(res.json().lines[0].restocked).toBe(false);
    expect(res.json().totalRestocked).toBe(0);

    // Net on-hand change is nil: the units came back and were scrapped.
    expect((await stockOf())!.onHand).toBe(15);

    // Both legs are recorded, so the ledger states how many were scrapped.
    const entries = await ledger();
    const returnRow = entries.find((e) => e.movementType === 'return');
    const writeOff = entries.find((e) => e.movementType === 'write_off');
    expect(returnRow).toMatchObject({ qtyDelta: 2, onHandAfter: 17 });
    expect(writeOff).toMatchObject({ qtyDelta: -2, onHandAfter: 15 });
    expect(returnRow!.correlationId).toBe(writeOff!.correlationId);
  });

  it('moves no stock for a missing unit but still records the refund', async () => {
    await receive(20);
    const order = await dispatchedOrder(5, 5);
    const before = (await ledger()).length;

    const res = await post(`/api/orders/${order.id}/returns`, {
      reason: 'never arrived back',
      lines: [
        { orderLineId: order.lines[0].id, qty: 1, condition: 'missing', refundAmount: '20.0000' },
      ],
    });

    expect(res.statusCode).toBe(201);
    expect(res.json().refundAmount).toBe('20.0000');
    expect(res.json().totalRestocked).toBe(0);

    expect((await stockOf())!.onHand).toBe(15); // unchanged
    expect((await ledger()).length).toBe(before); // no ledger rows at all
  });

  it('handles a mixed-condition return in one RMA', async () => {
    await receive(20);
    const order = await dispatchedOrder(6, 6);

    const res = await post(`/api/orders/${order.id}/returns`, {
      reason: 'partial return, mixed condition',
      lines: [
        { orderLineId: order.lines[0].id, qty: 2, condition: 'sellable' },
        { orderLineId: order.lines[0].id, qty: 1, condition: 'damaged' },
        { orderLineId: order.lines[0].id, qty: 1, condition: 'missing' },
      ],
    });

    expect(res.statusCode).toBe(201);
    expect(res.json().totalQty).toBe(4);
    expect(res.json().totalRestocked).toBe(2);

    // 14 after dispatch, +2 sellable, +1 damaged then -1 scrapped = 16
    expect((await stockOf())!.onHand).toBe(16);

    const current = await get(`/api/orders/${order.id}`);
    expect(current.json().lines[0].qtyReturned).toBe(4);
    expect(current.json().status).toBe('partially_returned');
  });

  it('restocks sellable units into a chosen warehouse', async () => {
    await receive(20);
    const order = await dispatchedOrder(5, 5);

    await post(`/api/orders/${order.id}/returns`, {
      warehouseId: otherWarehouseId,
      reason: 'returned to the returns bay',
      lines: [{ orderLineId: order.lines[0].id, qty: 2, condition: 'sellable' }],
    });

    expect((await stockOf(warehouseId))!.onHand).toBe(15); // not restocked here
    expect((await stockOf(otherWarehouseId))!.onHand).toBe(2);
  });

  it('restocks at the COGS the units shipped at, not at zero', async () => {
    await receive(20, '7.0000');
    const order = await dispatchedOrder(5, 5);

    await post(`/api/orders/${order.id}/returns`, {
      warehouseId: otherWarehouseId,
      reason: 'wrong size',
      lines: [{ orderLineId: order.lines[0].id, qty: 2, condition: 'sellable' }],
    });

    // Value moves back with the units instead of being destroyed.
    const restocked = await stockOf(otherWarehouseId);
    expect(restocked!.onHand).toBe(2);
    expect(restocked!.avgUnitCost).toBe('7.0000');
  });

  it('marks the order fully returned when everything dispatched comes back', async () => {
    await receive(20);
    const order = await dispatchedOrder(5, 5);

    const res = await post(`/api/orders/${order.id}/returns`, {
      reason: 'customer returned the lot',
      lines: [{ orderLineId: order.lines[0].id, qty: 5, condition: 'sellable' }],
    });

    expect(res.statusCode).toBe(201);
    expect((await get(`/api/orders/${order.id}`)).json().status).toBe('returned');
    expect((await stockOf())!.onHand).toBe(20); // back where it started
  });

  it('defaults the refund to the line price times the quantity', async () => {
    await receive(20);
    const order = await dispatchedOrder(5, 5);

    const res = await post(`/api/orders/${order.id}/returns`, {
      reason: 'two back',
      lines: [{ orderLineId: order.lines[0].id, qty: 2, condition: 'sellable' }],
    });

    expect(res.json().refundAmount).toBe('40.0000'); // 2 * 20.00
    expect(res.json().lines[0].refundAmount).toBe('40.0000');
  });
});

describe('return and cancellation guards', () => {
  afterAll(closeApp);

  it('refuses a return against an order that has not shipped', async () => {
    await receive(20);
    const order = await confirmedOrder(5);

    const res = await post(`/api/orders/${order.id}/returns`, {
      reason: 'nothing shipped',
      lines: [{ orderLineId: order.lines[0].id, qty: 1, condition: 'sellable' }],
    });

    expect(res.statusCode).toBe(400);
    expect(res.json().error.message).toContain('Nothing has been dispatched');
  });

  it('rejects a batch that over-returns one line across two entries', async () => {
    await receive(20);
    const order = await dispatchedOrder(5, 2);

    const res = await post(`/api/orders/${order.id}/returns`, {
      reason: 'over-return',
      lines: [
        { orderLineId: order.lines[0].id, qty: 2, condition: 'sellable' },
        { orderLineId: order.lines[0].id, qty: 1, condition: 'sellable' },
      ],
    });

    expect(res.statusCode).toBe(400);
    expect((await stockOf())!.onHand).toBe(18); // nothing came back
  });

  it('counts earlier returns when checking what is returnable', async () => {
    await receive(20);
    const order = await dispatchedOrder(5, 5);

    await post(`/api/orders/${order.id}/returns`, {
      reason: 'first return',
      lines: [{ orderLineId: order.lines[0].id, qty: 3, condition: 'sellable' }],
    });

    const res = await post(`/api/orders/${order.id}/returns`, {
      reason: 'too many on the second',
      lines: [{ orderLineId: order.lines[0].id, qty: 3, condition: 'sellable' }],
    });

    expect(res.statusCode).toBe(400);
    expect(res.json().error.message).toContain('only 2 of that line');
  });

  it('rejects a line belonging to another order', async () => {
    await receive(40);
    const first = await dispatchedOrder(5, 5);
    const second = await dispatchedOrder(5, 5);

    const res = await post(`/api/orders/${second.id}/returns`, {
      reason: 'wrong order',
      lines: [{ orderLineId: first.lines[0].id, qty: 1, condition: 'sellable' }],
    });

    expect(res.statusCode).toBe(400);
    expect(res.json().error.message).toContain('does not belong to this order');
  });

  it('refuses a return against a cancelled order', async () => {
    await receive(20);
    const order = await confirmedOrder(5);
    await post(`/api/orders/${order.id}/cancel`, { reason: 'cancelled before shipping' });

    const res = await post(`/api/orders/${order.id}/returns`, {
      reason: 'nope',
      lines: [{ orderLineId: order.lines[0].id, qty: 1, condition: 'sellable' }],
    });

    expect(res.statusCode).toBe(400);
    expect(res.json().error.message).toContain('cancelled order');
  });

  it('reconciles the ledger across cancel, dispatch and return', async () => {
    await receive(20);
    const order = await confirmedOrder(6);
    await post(`/api/orders/${order.id}/cancel-lines`, {
      lines: [{ orderLineId: order.lines[0].id, qty: 1 }],
      reason: 'one fewer',
    });
    await post(`/api/orders/${order.id}/shipments`, {
      lines: [{ orderLineId: order.lines[0].id, qty: 5 }],
    });
    await post(`/api/orders/${order.id}/returns`, {
      reason: 'mixed',
      lines: [
        { orderLineId: order.lines[0].id, qty: 1, condition: 'sellable' },
        { orderLineId: order.lines[0].id, qty: 1, condition: 'damaged' },
      ],
    });

    const res = await get('/api/inventory/reconcile');
    expect(res.json()).toEqual({ ok: true, drift: [] });
  });

  it('lets a warehouse user book a return but not cancel lines', async () => {
    const warehouseUser = await createUser([ROLES.WAREHOUSE]);
    await receive(20);
    const order = await dispatchedOrder(5, 5);

    const ret = await post(
      `/api/orders/${order.id}/returns`,
      {
        reason: 'booked in by the warehouse',
        lines: [{ orderLineId: order.lines[0].id, qty: 1, condition: 'sellable' }],
      },
      warehouseUser,
    );
    expect(ret.statusCode).toBe(201);

    const cancel = await post(
      `/api/orders/${order.id}/cancel-lines`,
      { lines: [{ orderLineId: order.lines[0].id, qty: 1 }], reason: 'not permitted' },
      warehouseUser,
    );
    expect(cancel.statusCode).toBe(403);
  });

  it('lists returns for an order', async () => {
    await receive(20);
    const order = await dispatchedOrder(5, 5);
    await post(`/api/orders/${order.id}/returns`, {
      reason: 'first',
      lines: [{ orderLineId: order.lines[0].id, qty: 1, condition: 'sellable' }],
    });
    await post(`/api/orders/${order.id}/returns`, {
      reason: 'second',
      lines: [{ orderLineId: order.lines[0].id, qty: 1, condition: 'damaged' }],
    });

    const res = await get(`/api/returns?orderId=${order.id}`);
    expect(res.json().meta.total).toBe(2);
    expect(res.json().data[0].orderNumber).toBe(order.orderNumber);
  });
});

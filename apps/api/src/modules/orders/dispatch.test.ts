import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { ROLES } from '@inventory/shared';
import { db } from '../../db/client';
import { stockItems, stockLedger } from '../../db/schema/index';
import { closeApp, createUser, getApp, idemKey, type TestUser } from '../../../test/helpers';

let admin: TestUser;
let platformId: number;
let warehouseId: number;
let variantId: number;
let secondVariantId: number;

async function post(url: string, payload: unknown, user: TestUser = admin, key?: string) {
  const app = await getApp();
  return app.inject({
    method: 'POST',
    url,
    headers: { ...user.auth, 'idempotency-key': key ?? idemKey() },
    payload: payload as never,
  });
}

async function get(url: string, user: TestUser = admin) {
  const app = await getApp();
  return app.inject({ method: 'GET', url, headers: user.auth });
}

async function stockOf(variant = variantId) {
  const rows = await db
    .select()
    .from(stockItems)
    .where(and(eq(stockItems.variantId, variant), eq(stockItems.warehouseId, warehouseId)));
  return rows[0] ?? null;
}

async function ledgerOf(variant = variantId) {
  return db
    .select()
    .from(stockLedger)
    .where(eq(stockLedger.variantId, variant))
    .orderBy(stockLedger.id);
}

async function receive(qty: number, unitCost = '5.0000', variant = variantId) {
  return post('/api/inventory/receipts', {
    warehouseId,
    lines: [{ variantId: variant, qty, unitCost }],
  });
}

/** A confirmed order for `qty` of the first variant. */
async function confirmedOrder(qty = 5) {
  const res = await post('/api/orders', {
    platformId,
    warehouseId,
    lines: [{ variantId, qtyOrdered: qty, unitPrice: '19.9900' }],
    confirm: true,
  });
  expect(res.statusCode, JSON.stringify(res.json())).toBe(201);
  return res.json();
}

beforeEach(async () => {
  admin = await createUser([ROLES.ADMIN]);

  const warehouse = await post('/api/catalog/warehouses', { code: 'MAIN', name: 'Main' });
  warehouseId = warehouse.json().id;

  const platform = await post('/api/sales/platforms', { code: 'TIKTOK', name: 'TikTok Shop' });
  platformId = platform.json().id;

  const product = await post('/api/catalog/products', {
    name: 'Merino Wool Socks',
    skuPrefix: 'SOCKS',
    variants: [{ attributes: { Colour: 'Red' } }, { attributes: { Colour: 'Blue' } }],
  });
  variantId = product.json().variants[0].id;
  secondVariantId = product.json().variants[1].id;
});

/**
 * Phase 6b acceptance criteria, verbatim.
 */
describe('ACCEPTANCE 6b: dispatch and partials', () => {
  afterAll(closeApp);

  it('dispatching 3 of 5 gives on_hand -3, reserved -3, partially_dispatched, cogs_unit set', async () => {
    await receive(20, '5.0000');
    const order = await confirmedOrder(5);

    const before = await stockOf();
    expect(before!.onHand).toBe(20);
    expect(before!.reserved).toBe(5);

    const shipment = await post(`/api/orders/${order.id}/shipments`, {
      lines: [{ orderLineId: order.lines[0].id, qty: 3 }],
      carrier: 'Royal Mail',
      trackingNumber: 'RM123456789GB',
    });
    expect(shipment.statusCode).toBe(201);

    const after = await stockOf();
    expect(after!.onHand).toBe(17); // -3
    expect(after!.reserved).toBe(2); // -3

    const current = await get(`/api/orders/${order.id}`);
    expect(current.json().status).toBe('partially_dispatched');
    expect(current.json().lines[0]).toMatchObject({
      qtyOrdered: 5,
      qtyDispatched: 3,
      qtyReserved: 2,
      qtyOutstanding: 2,
      cogsUnit: '5.0000',
      lineCogs: '15.0000',
    });

    // The sale ledger row moves both quantities in one entry.
    const sales = (await ledgerOf()).filter((e) => e.movementType === 'sale');
    expect(sales).toHaveLength(1);
    expect(sales[0]).toMatchObject({
      qtyDelta: -3,
      reservedDelta: -3,
      onHandAfter: 17,
      reservedAfter: 2,
      avgUnitCostAfter: '5.0000', // selling does not move the average
    });
  });

  it('dispatching the remaining 2 moves the order to dispatched', async () => {
    await receive(20, '5.0000');
    const order = await confirmedOrder(5);
    const lineId = order.lines[0].id;

    await post(`/api/orders/${order.id}/shipments`, { lines: [{ orderLineId: lineId, qty: 3 }] });
    const second = await post(`/api/orders/${order.id}/shipments`, {
      lines: [{ orderLineId: lineId, qty: 2 }],
    });

    expect(second.statusCode).toBe(201);

    const current = await get(`/api/orders/${order.id}`);
    expect(current.json().status).toBe('dispatched');
    expect(current.json().dispatchedAt).not.toBeNull();
    expect(current.json().totalDispatched).toBe(5);
    expect(current.json().totalReserved).toBe(0);

    const stock = await stockOf();
    expect(stock!.onHand).toBe(15);
    expect(stock!.reserved).toBe(0);
  });

  it('cogs_unit does not change when the average cost later moves', async () => {
    await receive(10, '4.0000');
    const order = await confirmedOrder(5);
    const lineId = order.lines[0].id;

    // Dispatch 3 while the average is 4.0000.
    await post(`/api/orders/${order.id}/shipments`, { lines: [{ orderLineId: lineId, qty: 3 }] });
    expect((await get(`/api/orders/${order.id}`)).json().lines[0].cogsUnit).toBe('4.0000');

    // A new receipt at 10.00 moves the average well above 4.00.
    await receive(20, '10.0000');
    const stock = await stockOf();
    expect(stock!.avgUnitCost).not.toBe('4.0000');

    // The already-dispatched line keeps the cost it shipped at (hard rule 8).
    expect((await get(`/api/orders/${order.id}`)).json().lines[0].cogsUnit).toBe('4.0000');

    // And the remaining 2 units ship at the ORIGINAL snapshot too, because a
    // line's cogs_unit is written once and never recalculated.
    await post(`/api/orders/${order.id}/shipments`, { lines: [{ orderLineId: lineId, qty: 2 }] });

    const final = await get(`/api/orders/${order.id}`);
    expect(final.json().lines[0].cogsUnit).toBe('4.0000');
    expect(final.json().lines[0].lineCogs).toBe('20.0000'); // 5 * 4.00
    expect(final.json().totalCogs).toBe('20.0000');
  });

  it('rejects dispatching more than ordered - dispatched - cancelled', async () => {
    await receive(20, '5.0000');
    const order = await confirmedOrder(5);
    const lineId = order.lines[0].id;

    const tooMany = await post(`/api/orders/${order.id}/shipments`, {
      lines: [{ orderLineId: lineId, qty: 6 }],
    });
    expect(tooMany.statusCode).toBe(400);
    expect(tooMany.json().error.message).toContain('only 5 is still outstanding');

    await post(`/api/orders/${order.id}/shipments`, { lines: [{ orderLineId: lineId, qty: 3 }] });

    const overRemaining = await post(`/api/orders/${order.id}/shipments`, {
      lines: [{ orderLineId: lineId, qty: 3 }],
    });
    expect(overRemaining.statusCode).toBe(400);
    expect(overRemaining.json().error.message).toContain('only 2 is still outstanding');

    // Nothing extra moved.
    const stock = await stockOf();
    expect(stock!.onHand).toBe(17);
    expect(stock!.reserved).toBe(2);
  });
});

describe('dispatch behaviour', () => {
  afterAll(closeApp);

  it('refuses to dispatch an unconfirmed order', async () => {
    await receive(20);
    const res = await post('/api/orders', {
      platformId,
      warehouseId,
      lines: [{ variantId, qtyOrdered: 5, unitPrice: '10.0000' }],
    });
    const order = res.json();

    const shipment = await post(`/api/orders/${order.id}/shipments`, {
      lines: [{ orderLineId: order.lines[0].id, qty: 1 }],
    });

    expect(shipment.statusCode).toBe(400);
    expect(shipment.json().error.message).toContain('Only a confirmed order');
  });

  it('rejects a batch that over-dispatches one line across two entries', async () => {
    await receive(20);
    const order = await confirmedOrder(5);
    const lineId = order.lines[0].id;

    const res = await post(`/api/orders/${order.id}/shipments`, {
      lines: [
        { orderLineId: lineId, qty: 3 },
        { orderLineId: lineId, qty: 3 },
      ],
    });

    expect(res.statusCode).toBe(400);
    expect((await stockOf())!.onHand).toBe(20); // nothing moved
  });

  it('rejects a line belonging to another order', async () => {
    await receive(20);
    const first = await confirmedOrder(5);
    const second = await confirmedOrder(5);

    const res = await post(`/api/orders/${second.id}/shipments`, {
      lines: [{ orderLineId: first.lines[0].id, qty: 1 }],
    });

    expect(res.statusCode).toBe(400);
    expect(res.json().error.message).toContain('does not belong to this order');
  });

  it('dispatches a multi-line order across several parcels', async () => {
    await receive(20, '5.0000', variantId);
    await receive(20, '8.0000', secondVariantId);

    const created = await post('/api/orders', {
      platformId,
      warehouseId,
      lines: [
        { variantId, qtyOrdered: 4, unitPrice: '10.0000' },
        { variantId: secondVariantId, qtyOrdered: 6, unitPrice: '20.0000' },
      ],
      confirm: true,
    });
    const order = created.json();

    // First parcel: all of line 1, part of line 2.
    await post(`/api/orders/${order.id}/shipments`, {
      lines: [
        { orderLineId: order.lines[0].id, qty: 4 },
        { orderLineId: order.lines[1].id, qty: 2 },
      ],
    });

    let current = await get(`/api/orders/${order.id}`);
    expect(current.json().status).toBe('partially_dispatched');
    expect((await stockOf(variantId))!.onHand).toBe(16);
    expect((await stockOf(secondVariantId))!.onHand).toBe(18);

    // Second parcel: the balance of line 2.
    await post(`/api/orders/${order.id}/shipments`, {
      lines: [{ orderLineId: order.lines[1].id, qty: 4 }],
    });

    current = await get(`/api/orders/${order.id}`);
    expect(current.json().status).toBe('dispatched');
    // 4 * 5.00 + 6 * 8.00 = 68.00
    expect(current.json().totalCogs).toBe('68.0000');
  });

  it('serialises two concurrent dispatches of the same order', async () => {
    await receive(20);
    const order = await confirmedOrder(5);
    const lineId = order.lines[0].id;

    // Genuinely parallel, different keys — the order header lock is what stops
    // both reading the same outstanding quantity.
    const results = await Promise.all([
      post(`/api/orders/${order.id}/shipments`, { lines: [{ orderLineId: lineId, qty: 4 }] }),
      post(`/api/orders/${order.id}/shipments`, { lines: [{ orderLineId: lineId, qty: 4 }] }),
    ]);

    expect(results.filter((r) => r.statusCode === 201)).toHaveLength(1);

    const stock = await stockOf();
    expect(stock!.onHand).toBe(16);
    expect(stock!.reserved).toBe(1);
  });

  it('replays a dispatch rather than shipping twice', async () => {
    await receive(20);
    const order = await confirmedOrder(5);
    const key = idemKey();
    const payload = { lines: [{ orderLineId: order.lines[0].id, qty: 3 }] };

    const first = await post(`/api/orders/${order.id}/shipments`, payload, admin, key);
    const second = await post(`/api/orders/${order.id}/shipments`, payload, admin, key);

    expect(first.statusCode).toBe(201);
    expect(second.headers['idempotent-replay']).toBe('true');
    expect((await stockOf())!.onHand).toBe(17); // not 14
  });

  it('links the shipment to the ledger rows it produced', async () => {
    await receive(20);
    const order = await confirmedOrder(5);

    const shipment = await post(`/api/orders/${order.id}/shipments`, {
      lines: [{ orderLineId: order.lines[0].id, qty: 3 }],
    });
    const body = shipment.json();

    expect(body.shipmentNumber).toMatch(/^SH-\d{4}-00001$/);
    expect(body.totalQty).toBe(3);
    expect(body.totalCogs).toBe('15.0000');
    expect(body.dispatchedByName).toBe('Test User');

    const ledger = await get(`/api/inventory/ledger?correlationId=${body.correlationId}`);
    expect(ledger.json().meta.total).toBe(1);
    expect(ledger.json().data[0].movementType).toBe('sale');
  });

  it('reconciles the ledger after a full dispatch', async () => {
    await receive(20);
    const order = await confirmedOrder(5);
    await post(`/api/orders/${order.id}/shipments`, {
      lines: [{ orderLineId: order.lines[0].id, qty: 5 }],
    });

    const res = await get('/api/inventory/reconcile');
    expect(res.json()).toEqual({ ok: true, drift: [] });
  });
});

describe('delivery and cancellation after partial dispatch', () => {
  afterAll(closeApp);

  it('marks a shipment delivered and closes the order when nothing is outstanding', async () => {
    await receive(20);
    const order = await confirmedOrder(5);
    const shipment = await post(`/api/orders/${order.id}/shipments`, {
      lines: [{ orderLineId: order.lines[0].id, qty: 5 }],
    });

    const delivered = await post(`/api/shipments/${shipment.json().id}/delivered`, {});

    expect(delivered.json().status).toBe('delivered');
    const current = await get(`/api/orders/${order.id}`);
    expect(current.json().status).toBe('delivered');
    expect(current.json().deliveredAt).not.toBeNull();
  });

  it('leaves the order dispatched while another parcel is still in transit', async () => {
    await receive(20);
    const order = await confirmedOrder(5);
    const lineId = order.lines[0].id;

    const first = await post(`/api/orders/${order.id}/shipments`, {
      lines: [{ orderLineId: lineId, qty: 3 }],
    });
    await post(`/api/orders/${order.id}/shipments`, { lines: [{ orderLineId: lineId, qty: 2 }] });

    await post(`/api/shipments/${first.json().id}/delivered`, {});

    // One parcel delivered, one still out — the order is not delivered yet.
    expect((await get(`/api/orders/${order.id}`)).json().status).toBe('dispatched');
  });

  it('cancelling after a partial dispatch releases only what is still reserved', async () => {
    await receive(20);
    const order = await confirmedOrder(5);
    await post(`/api/orders/${order.id}/shipments`, {
      lines: [{ orderLineId: order.lines[0].id, qty: 3 }],
    });

    const cancelled = await post(`/api/orders/${order.id}/cancel`, {
      reason: 'customer cancelled the balance',
    });

    expect(cancelled.statusCode).toBe(200);
    expect(cancelled.json().status).toBe('cancelled');
    expect(cancelled.json().lines[0]).toMatchObject({
      qtyDispatched: 3,
      qtyCancelled: 2,
      qtyReserved: 0,
      qtyOutstanding: 0,
    });

    const stock = await stockOf();
    // The 3 that shipped stay gone; the 2 still reserved are released.
    expect(stock!.onHand).toBe(17);
    expect(stock!.reserved).toBe(0);

    expect((await get('/api/inventory/reconcile')).json().ok).toBe(true);
  });

  it('refuses to cancel a fully dispatched order', async () => {
    await receive(20);
    const order = await confirmedOrder(5);
    await post(`/api/orders/${order.id}/shipments`, {
      lines: [{ orderLineId: order.lines[0].id, qty: 5 }],
    });

    const res = await post(`/api/orders/${order.id}/cancel`, { reason: 'too late' });

    expect(res.statusCode).toBe(422);
    expect(res.json().error.code).toBe('INVALID_STATE_TRANSITION');
  });

  it('lets a warehouse user dispatch but not cancel', async () => {
    const warehouseUser = await createUser([ROLES.WAREHOUSE]);
    await receive(20);
    const order = await confirmedOrder(5);

    const shipment = await post(
      `/api/orders/${order.id}/shipments`,
      { lines: [{ orderLineId: order.lines[0].id, qty: 2 }] },
      warehouseUser,
    );
    expect(shipment.statusCode).toBe(201);

    const cancel = await post(
      `/api/orders/${order.id}/cancel`,
      { reason: 'not permitted' },
      warehouseUser,
    );
    expect(cancel.statusCode).toBe(403);
    expect(cancel.json().error.details).toEqual({ required: 'order:cancel' });
  });
});

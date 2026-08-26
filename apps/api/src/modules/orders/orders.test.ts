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

async function patch(url: string, payload: unknown, user: TestUser = admin) {
  const app = await getApp();
  return app.inject({
    method: 'PATCH',
    url,
    headers: { ...user.auth, 'idempotency-key': idemKey() },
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

/** A draft order for `qty` of the first variant. */
async function makeOrder(qty = 5, extra: Record<string, unknown> = {}) {
  const res = await post('/api/orders', {
    platformId,
    warehouseId,
    lines: [{ variantId, qtyOrdered: qty, unitPrice: '19.9900' }],
    ...extra,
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
 * Phase 6a acceptance criteria, verbatim.
 */
describe('ACCEPTANCE 6a: confirming an order reserves stock', () => {
  afterAll(closeApp);

  it('confirming 5 units reduces available by 5 and leaves on_hand unchanged', async () => {
    await receive(20);
    const before = await stockOf();
    expect(before!.onHand).toBe(20);
    expect(before!.reserved).toBe(0);

    const order = await makeOrder(5);
    const confirmed = await post(`/api/orders/${order.id}/confirm`, {});

    expect(confirmed.statusCode).toBe(200);
    expect(confirmed.json().status).toBe('confirmed');
    expect(confirmed.json().totalReserved).toBe(5);

    const after = await stockOf();
    expect(after!.onHand).toBe(20); // unchanged — the units are still here
    expect(after!.reserved).toBe(5);

    // available = on_hand - reserved
    const levels = await get(`/api/inventory/stock?variantId=${variantId}`);
    expect(levels.json().data[0].available).toBe(15); // was 20
    expect(levels.json().data[0].onHand).toBe(20);
  });

  it('confirming more than available throws InsufficientStockError', async () => {
    await receive(3);
    const order = await makeOrder(5);

    const res = await post(`/api/orders/${order.id}/confirm`, {});

    expect(res.statusCode).toBe(422);
    expect(res.json().error.code).toBe('INSUFFICIENT_STOCK');
    expect(res.json().error.details).toMatchObject({ requested: 5, available: 3 });

    // Nothing moved and the order is still a draft.
    const stock = await stockOf();
    expect(stock!.reserved).toBe(0);
    expect((await get(`/api/orders/${order.id}`)).json().status).toBe('draft');
  });

  it('replaying confirm with the same Idempotency-Key does not double-reserve', async () => {
    await receive(20);
    const order = await makeOrder(5);
    const key = idemKey();

    const first = await post(`/api/orders/${order.id}/confirm`, {}, admin, key);
    const second = await post(`/api/orders/${order.id}/confirm`, {}, admin, key);

    expect(first.statusCode).toBe(200);
    expect(second.headers['idempotent-replay']).toBe('true');
    expect(second.json()).toEqual(first.json());

    const stock = await stockOf();
    expect(stock!.reserved).toBe(5); // not 10

    const reservations = (await ledgerOf()).filter((e) => e.movementType === 'reservation');
    expect(reservations).toHaveLength(1);
  });

  it('a reservation ledger row exists with qty_delta 0 and reserved_delta 5', async () => {
    await receive(20);
    const order = await makeOrder(5);
    await post(`/api/orders/${order.id}/confirm`, {});

    const reservations = (await ledgerOf()).filter((e) => e.movementType === 'reservation');

    expect(reservations).toHaveLength(1);
    expect(reservations[0]).toMatchObject({
      movementType: 'reservation',
      qtyDelta: 0,
      reservedDelta: 5,
      onHandAfter: 20,
      reservedAfter: 5,
      refType: 'order_line',
    });
    expect(reservations[0]!.refId).toBe(String(order.lines[0].id));
  });
});

describe('order creation', () => {
  afterAll(closeApp);

  it('allocates sequential order numbers', async () => {
    const first = await makeOrder();
    const second = await makeOrder();

    const year = new Date().getUTCFullYear();
    expect(first.orderNumber).toBe(`SO-${year}-00001`);
    expect(second.orderNumber).toBe(`SO-${year}-00002`);
  });

  it('takes the price from the platform listing when a line omits one', async () => {
    const listing = await post('/api/sales/listings', {
      variantId,
      platformId,
      price: '14.9900',
      status: 'active',
    });

    const res = await post('/api/orders', {
      platformId,
      warehouseId,
      lines: [{ variantId, qtyOrdered: 3 }],
    });

    expect(res.json().lines[0].unitPrice).toBe('14.9900');
    expect(res.json().lines[0].listingId).toBe(listing.json().id);
    expect(res.json().orderGross).toBe('44.9700');
  });

  it('requires an explicit price when the variant is not listed', async () => {
    const res = await post('/api/orders', {
      platformId,
      warehouseId,
      lines: [{ variantId, qtyOrdered: 3 }],
    });

    expect(res.statusCode).toBe(400);
    expect(res.json().error.message).toContain('not listed on that platform');
  });

  it('computes orderGross from line totals after line discounts', async () => {
    const res = await post('/api/orders', {
      platformId,
      warehouseId,
      lines: [
        { variantId, qtyOrdered: 2, unitPrice: '10.0000', lineDiscount: '3.0000' },
        { variantId: secondVariantId, qtyOrdered: 1, unitPrice: '25.5000' },
      ],
    });

    // (2*10 - 3) + 25.50 = 42.50
    expect(res.json().orderGross).toBe('42.5000');
    expect(res.json().totalOrdered).toBe(3);
  });

  it('can create and confirm in one call, reserving atomically', async () => {
    await receive(20);

    const res = await post('/api/orders', {
      platformId,
      warehouseId,
      lines: [{ variantId, qtyOrdered: 5, unitPrice: '19.9900' }],
      confirm: true,
    });

    expect(res.statusCode).toBe(201);
    expect(res.json().status).toBe('confirmed');
    expect((await stockOf())!.reserved).toBe(5);
  });

  it('creates no order at all when create-and-confirm cannot reserve', async () => {
    await receive(2);

    const res = await post('/api/orders', {
      platformId,
      warehouseId,
      lines: [{ variantId, qtyOrdered: 5, unitPrice: '19.9900' }],
      confirm: true,
    });

    expect(res.statusCode).toBe(422);
    // The whole transaction rolled back — no orphaned draft left behind.
    expect((await get('/api/orders')).json().meta.total).toBe(0);
    expect((await stockOf())!.reserved).toBe(0);
  });

  it('rejects a duplicate external order id on one platform', async () => {
    await makeOrder(1, { externalOrderId: 'TT-99887' });
    const res = await post('/api/orders', {
      platformId,
      warehouseId,
      externalOrderId: 'TT-99887',
      lines: [{ variantId, qtyOrdered: 1, unitPrice: '10.0000' }],
    });

    expect(res.statusCode).toBe(409);
    expect(res.json().error.message).toContain('external id');
  });

  it('allows the same external id on a different platform', async () => {
    const other = await post('/api/sales/platforms', { code: 'EBAY', name: 'eBay' });
    await makeOrder(1, { externalOrderId: 'X-1' });

    const res = await post('/api/orders', {
      platformId: other.json().id,
      warehouseId,
      externalOrderId: 'X-1',
      lines: [{ variantId, qtyOrdered: 1, unitPrice: '10.0000' }],
    });

    expect(res.statusCode).toBe(201);
  });

  it('refuses to sell an archived variant', async () => {
    const product = await post('/api/catalog/products', {
      name: 'Discontinued',
      skuPrefix: 'DISC',
    });
    await post(`/api/catalog/products/${product.json().id}/archive`, {});

    const res = await post('/api/orders', {
      platformId,
      warehouseId,
      lines: [
        { variantId: product.json().variants[0].id, qtyOrdered: 1, unitPrice: '10.0000' },
      ],
    });

    expect(res.statusCode).toBe(400);
    expect(res.json().error.message).toContain('archived variant');
  });
});

describe('confirmation rules', () => {
  afterAll(closeApp);

  it('rejects the whole order when only one line is short', async () => {
    await receive(10, '5.0000', variantId);
    // secondVariantId has no stock at all.

    const res = await post('/api/orders', {
      platformId,
      warehouseId,
      lines: [
        { variantId, qtyOrdered: 5, unitPrice: '10.0000' },
        { variantId: secondVariantId, qtyOrdered: 1, unitPrice: '10.0000' },
      ],
      confirm: true,
    });

    expect(res.statusCode).toBe(422);
    // Validate ALL before applying ANY — the satisfiable line reserved nothing.
    expect((await stockOf())!.reserved).toBe(0);
    expect((await ledgerOf()).filter((e) => e.movementType === 'reservation')).toHaveLength(0);
  });

  it('refuses to confirm the same order twice', async () => {
    await receive(20);
    const order = await makeOrder(5);
    await post(`/api/orders/${order.id}/confirm`, {});

    const again = await post(`/api/orders/${order.id}/confirm`, {});

    expect(again.statusCode).toBe(422);
    expect(again.json().error.code).toBe('INVALID_STATE_TRANSITION');
    expect((await stockOf())!.reserved).toBe(5);
  });

  it('refuses to confirm a cancelled order', async () => {
    await receive(20);
    const order = await makeOrder(5);
    await post(`/api/orders/${order.id}/cancel`, { reason: 'customer changed their mind' });

    const res = await post(`/api/orders/${order.id}/confirm`, {});
    expect(res.statusCode).toBe(422);
  });

  it('serialises two concurrent confirms of the same order', async () => {
    await receive(20);
    const order = await makeOrder(5);

    // Genuinely parallel with different keys, so idempotency cannot mask it —
    // the order header lock is what prevents a double reservation.
    const results = await Promise.all([
      post(`/api/orders/${order.id}/confirm`, {}),
      post(`/api/orders/${order.id}/confirm`, {}),
    ]);

    const ok = results.filter((r) => r.statusCode === 200);
    expect(ok).toHaveLength(1);

    const stock = await stockOf();
    expect(stock!.reserved).toBe(5); // not 10
  });

  it('lets several orders share the available stock until it runs out', async () => {
    await receive(10);

    const first = await makeOrder(6);
    const second = await makeOrder(6);

    expect((await post(`/api/orders/${first.id}/confirm`, {})).statusCode).toBe(200);
    const blocked = await post(`/api/orders/${second.id}/confirm`, {});

    expect(blocked.statusCode).toBe(422);
    expect(blocked.json().error.details).toMatchObject({ available: 4 });
    expect((await stockOf())!.reserved).toBe(6);
  });

  it('keeps reserved within on_hand even across several orders', async () => {
    await receive(10);
    for (const qty of [4, 4]) {
      const order = await makeOrder(qty);
      await post(`/api/orders/${order.id}/confirm`, {});
    }

    const stock = await stockOf();
    expect(stock!.reserved).toBe(8);
    expect(stock!.reserved).toBeLessThanOrEqual(stock!.onHand);
  });
});

describe('cancelling before dispatch', () => {
  afterAll(closeApp);

  it('releases the reservation and writes a release ledger row', async () => {
    await receive(20);
    const order = await makeOrder(5);
    await post(`/api/orders/${order.id}/confirm`, {});

    const cancelled = await post(`/api/orders/${order.id}/cancel`, {
      reason: 'customer changed their mind',
    });

    expect(cancelled.statusCode).toBe(200);
    expect(cancelled.json().status).toBe('cancelled');
    expect(cancelled.json().totalCancelled).toBe(5);
    expect(cancelled.json().totalReserved).toBe(0);

    const stock = await stockOf();
    expect(stock!.reserved).toBe(0);
    expect(stock!.onHand).toBe(20); // never moved

    const releases = (await ledgerOf()).filter((e) => e.movementType === 'release');
    expect(releases).toHaveLength(1);
    expect(releases[0]).toMatchObject({ qtyDelta: 0, reservedDelta: -5, reservedAfter: 0 });
  });

  it('cancels a draft without touching stock', async () => {
    await receive(20);
    const order = await makeOrder(5);

    const cancelled = await post(`/api/orders/${order.id}/cancel`, { reason: 'raised in error' });

    expect(cancelled.json().status).toBe('cancelled');
    expect((await stockOf())!.reserved).toBe(0);
    expect((await ledgerOf()).filter((e) => e.movementType === 'release')).toHaveLength(0);
  });

  it('requires a reason', async () => {
    const order = await makeOrder(5);
    const res = await post(`/api/orders/${order.id}/cancel`, {});
    expect(res.statusCode).toBe(400);
  });

  it('reconciles the ledger against stock after confirm and cancel', async () => {
    await receive(20);
    const order = await makeOrder(5);
    await post(`/api/orders/${order.id}/confirm`, {});
    await post(`/api/orders/${order.id}/cancel`, { reason: 'out of area' });

    const res = await get('/api/inventory/reconcile');
    expect(res.json()).toEqual({ ok: true, drift: [] });
  });
});

describe('editing, listing and permissions', () => {
  afterAll(closeApp);

  it('allows editing a draft but not a confirmed order', async () => {
    await receive(20);
    const order = await makeOrder(5);

    const edited = await patch(`/api/orders/${order.id}`, {
      lines: [{ variantId, qtyOrdered: 8, unitPrice: '12.0000' }],
    });
    expect(edited.statusCode).toBe(200);
    expect(edited.json().totalOrdered).toBe(8);
    expect(edited.json().orderGross).toBe('96.0000');

    await post(`/api/orders/${order.id}/confirm`, {});

    const blocked = await patch(`/api/orders/${order.id}`, {
      lines: [{ variantId, qtyOrdered: 99, unitPrice: '12.0000' }],
    });
    expect(blocked.statusCode).toBe(400);
    expect(blocked.json().error.message).toContain('Only a draft');
    expect((await stockOf())!.reserved).toBe(8);
  });

  it('filters orders by status and platform', async () => {
    await receive(20);
    const draft = await makeOrder(1);
    const confirmed = await makeOrder(1);
    await post(`/api/orders/${confirmed.id}/confirm`, {});

    const drafts = await get('/api/orders?status=draft');
    expect(drafts.json().meta.total).toBe(1);
    expect(drafts.json().data[0].id).toBe(draft.id);

    const byPlatform = await get(`/api/orders?platformId=${platformId}`);
    expect(byPlatform.json().meta.total).toBe(2);
  });

  it('lets a warehouse user read orders but not create them', async () => {
    const warehouseUser = await createUser([ROLES.WAREHOUSE]);

    expect((await get('/api/orders', warehouseUser)).statusCode).toBe(200);

    const res = await post(
      '/api/orders',
      { platformId, warehouseId, lines: [{ variantId, qtyOrdered: 1, unitPrice: '1.0000' }] },
      warehouseUser,
    );
    expect(res.statusCode).toBe(403);
    expect(res.json().error.details).toEqual({ required: 'order:write' });
  });

  it('writes audit rows for creation and confirmation', async () => {
    await receive(20);
    const order = await makeOrder(5);
    await post(`/api/orders/${order.id}/confirm`, {});

    const audit = await get('/api/admin/audit-logs?entityType=order');
    expect(audit.json().meta.total).toBe(2); // create + confirm
    expect(audit.json().data.every((r: { userId: number }) => r.userId === admin.id)).toBe(true);
  });

  it('requires an Idempotency-Key on order mutations', async () => {
    const app = await getApp();
    const res = await app.inject({
      method: 'POST',
      url: '/api/orders',
      headers: admin.auth,
      payload: { platformId, warehouseId, lines: [{ variantId, qtyOrdered: 1, unitPrice: '1' }] },
    });

    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe('IDEMPOTENCY_KEY_REQUIRED');
  });
});

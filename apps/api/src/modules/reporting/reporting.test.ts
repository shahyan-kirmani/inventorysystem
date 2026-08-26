import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import pino from 'pino';
import { ROLES } from '@inventory/shared';
import { closeApp, createUser, getApp, idemKey, type TestUser } from '../../../test/helpers';
import { enqueue } from '../../jobs/queue';
import { JobRunner } from '../../jobs/runner';

let admin: TestUser;
let platformId: number;
let warehouseId: number;
let variantId: number;
let supplierId: number;

async function post(url: string, payload: unknown, user: TestUser = admin) {
  const app = await getApp();
  return app.inject({
    method: 'POST',
    url,
    headers: { ...user.auth, 'idempotency-key': idemKey() },
    payload: payload as never,
  });
}

async function put(url: string, payload: unknown, user: TestUser = admin) {
  const app = await getApp();
  return app.inject({
    method: 'PUT',
    url,
    headers: { ...user.auth, 'idempotency-key': idemKey() },
    payload: payload as never,
  });
}

async function get(url: string, user: TestUser = admin) {
  const app = await getApp();
  return app.inject({ method: 'GET', url, headers: user.auth });
}

async function receive(qty: number, unitCost = '6.0000') {
  return post('/api/inventory/receipts', {
    warehouseId,
    lines: [{ variantId, qty, unitCost }],
  });
}

/** Sells `qty` units, dispatching them so they count as demand. */
async function sell(qty: number, unitPrice = '20.0000') {
  const order = await post('/api/orders', {
    platformId,
    warehouseId,
    lines: [{ variantId, qtyOrdered: qty, unitPrice }],
    confirm: true,
  });
  const body = order.json();
  await post(`/api/orders/${body.id}/shipments`, {
    lines: [{ orderLineId: body.lines[0].id, qty }],
  });
  return body;
}

/** Runs one job cycle deterministically instead of waiting for the interval. */
function runner() {
  return new JobRunner(pino({ level: 'silent' }), 60_000, 10);
}

beforeEach(async () => {
  admin = await createUser([ROLES.ADMIN]);

  const warehouse = await post('/api/catalog/warehouses', { code: 'MAIN', name: 'Main' });
  warehouseId = warehouse.json().id;

  const platform = await post('/api/sales/platforms', { code: 'TIKTOK', name: 'TikTok Shop' });
  platformId = platform.json().id;

  const supplier = await post('/api/costing/suppliers', {
    code: 'ACME',
    name: 'Acme Mills',
    leadTimeDays: 14,
  });
  supplierId = supplier.json().id;

  const product = await post('/api/catalog/products', {
    name: 'Merino Wool Socks',
    skuPrefix: 'SOCKS',
  });
  variantId = product.json().variants[0].id;

  await post('/api/purchasing/supplier-variants', {
    supplierId,
    variantId,
    unitPrice: '6.0000',
    moq: 10,
    isPreferred: true,
  });
});

/**
 * Phase 10 acceptance: dropping a variant below its reorder point produces a
 * dashboard warning and a notification within one job cycle.
 */
describe('ACCEPTANCE 10: low stock raises a warning and a notification', () => {
  afterAll(closeApp);

  it('flags the dashboard and notifies within one job cycle', async () => {
    await receive(200);
    await sell(60); // 60 units of demand, so the reorder point is well above zero

    // Comfortably stocked: nothing to warn about.
    let dashboard = await get('/api/dashboard');
    expect(dashboard.json().lowStockCount).toBe(0);

    expect((await get('/api/notifications')).json().meta.total).toBe(0);

    // Write most of the stock off so projected falls below the reorder point.
    await post('/api/inventory/adjustments', {
      warehouseId,
      lines: [{ variantId, qtyDelta: -135 }],
      reason: 'stocktake write-off',
    });

    dashboard = await get('/api/dashboard');
    expect(dashboard.json().lowStockCount).toBe(1);

    // One job cycle raises the notification.
    await enqueue('low_stock_check');
    const processed = await runner().tick();
    expect(processed).toBe(1);

    const notifications = await get('/api/notifications');
    expect(notifications.json().meta.total).toBe(1);
    const alert = notifications.json().data[0];
    expect(alert.type).toBe('low_stock');
    expect(alert.title).toContain('SOCKS');
    expect(alert.title).toContain('MAIN');
    expect(alert.body).toContain('reorder point');
    expect(alert.readAt).toBeNull();

    expect((await get('/api/dashboard')).json().unreadNotifications).toBe(1);
  });

  it('does not raise the same alert again on the next cycle', async () => {
    await receive(200);
    await sell(60);
    await post('/api/inventory/adjustments', {
      warehouseId,
      lines: [{ variantId, qtyDelta: -135 }],
      reason: 'write-off',
    });

    await enqueue('low_stock_check');
    await runner().tick();
    await enqueue('low_stock_check', {}, { dedupeKey: 'second-cycle' });
    await runner().tick();

    // Deduplicated while unread — one live alert per variant and warehouse.
    expect((await get('/api/notifications')).json().meta.total).toBe(1);
  });

  it('raises a fresh alert once the previous one has been read', async () => {
    await receive(200);
    await sell(60);
    await post('/api/inventory/adjustments', {
      warehouseId,
      lines: [{ variantId, qtyDelta: -135 }],
      reason: 'write-off',
    });

    await enqueue('low_stock_check');
    await runner().tick();

    const first = (await get('/api/notifications')).json().data[0];
    await post(`/api/notifications/${first.id}/read`, {});

    await enqueue('low_stock_check', {}, { dedupeKey: 'after-read' });
    await runner().tick();

    expect((await get('/api/notifications')).json().meta.total).toBe(2);
    expect((await get('/api/notifications?unreadOnly=true')).json().meta.total).toBe(1);
  });

  it('marks the alert critical when projected stock hits zero', async () => {
    await receive(200);
    await sell(60);
    await post('/api/inventory/adjustments', {
      warehouseId,
      lines: [{ variantId, qtyDelta: -140 }],
      reason: 'everything gone',
    });

    await enqueue('low_stock_check');
    await runner().tick();

    expect((await get('/api/notifications')).json().data[0].severity).toBe('critical');
  });

  it('counts stock in transit, so an issued PO clears the warning', async () => {
    await receive(200);
    await sell(60);
    await post('/api/inventory/adjustments', {
      warehouseId,
      lines: [{ variantId, qtyDelta: -135 }],
      reason: 'write-off',
    });

    expect((await get('/api/dashboard')).json().lowStockCount).toBe(1);

    const po = await post('/api/purchasing/purchase-orders', {
      supplierId,
      warehouseId,
      lines: [{ variantId, qtyOrdered: 200 }],
    });
    await post(`/api/purchasing/purchase-orders/${po.json().id}/issue`, {});

    // projected = on_hand - reserved + in_transit, so the order covers it.
    expect((await get('/api/dashboard')).json().lowStockCount).toBe(0);
  });
});

describe('reorder recommendations', () => {
  afterAll(closeApp);

  it('shows every input alongside the suggested quantity', async () => {
    await receive(200);
    await sell(60);
    await post('/api/inventory/adjustments', {
      warehouseId,
      lines: [{ variantId, qtyDelta: -135 }],
      reason: 'write-off',
    });

    const res = await get('/api/reorder/recommendations?reviewPeriodDays=30');
    expect(res.statusCode).toBe(200);

    const rec = res.json().data[0];

    // Every input the calculation used is on the response.
    expect(rec).toMatchObject({
      sku: 'SOCKS',
      warehouseCode: 'MAIN',
      unitsSoldInWindow: 60,
      demandWindowDays: 30,
      leadTimeDays: 14, // from the supplier
      safetyStockDays: 7,
      reviewPeriodDays: 30,
      reserved: 0,
      inTransit: 0,
      reorderPointIsOverride: false,
      belowReorderPoint: true,
    });

    // And the derived figures follow from them: 2/day, 28 + 14 = 42.
    expect(rec.avgDailySales).toBe('2.0000');
    expect(rec.demandOverLeadTime).toBe(28);
    expect(rec.safetyStock).toBe(14);
    expect(rec.reorderPoint).toBe(42);
    expect(rec.projected).toBe(5);
    expect(rec.shortfall).toBe(37);
    expect(rec.suggestedOrderQty).toBe(97); // 42 + 60 - 5

    expect(rec.preferredSupplierName).toBe('Acme Mills');
    expect(rec.supplierUnitPrice).toBe('6.0000');
  });

  it('honours a hand-set reorder point', async () => {
    await receive(200);
    await sell(60);

    await put('/api/reorder/settings', {
      variantId,
      warehouseId,
      reorderPoint: 500,
      safetyStockDays: 7,
      demandWindowDays: 30,
      minOrderQty: 1,
    });

    const rec = (await get('/api/reorder/recommendations')).json().data[0];
    expect(rec.reorderPoint).toBe(500);
    expect(rec.reorderPointIsOverride).toBe(true);
    expect(rec.belowReorderPoint).toBe(true); // 140 projected against 500
  });

  it('excludes a variant whose policy is deactivated', async () => {
    await receive(200);
    await sell(60);
    await post('/api/inventory/adjustments', {
      warehouseId,
      lines: [{ variantId, qtyDelta: -135 }],
      reason: 'write-off',
    });

    expect((await get('/api/reorder/recommendations')).json().meta.total).toBe(1);

    await put('/api/reorder/settings', {
      variantId,
      warehouseId,
      isActive: false,
      safetyStockDays: 7,
      demandWindowDays: 30,
      minOrderQty: 1,
    });

    expect((await get('/api/reorder/recommendations')).json().meta.total).toBe(0);
  });

  it('lists everything when onlyBelowPoint is off', async () => {
    await receive(500);
    await sell(60);

    expect((await get('/api/reorder/recommendations')).json().meta.total).toBe(0);
    expect(
      (await get('/api/reorder/recommendations?onlyBelowPoint=false')).json().meta.total,
    ).toBe(1);
  });

  it('raises a draft PO from a recommendation in one call', async () => {
    await receive(200);
    await sell(60);
    await post('/api/inventory/adjustments', {
      warehouseId,
      lines: [{ variantId, qtyDelta: -135 }],
      reason: 'write-off',
    });

    const res = await post('/api/reorder/draft-po', {
      warehouseId,
      supplierId,
      variantIds: [variantId],
      reviewPeriodDays: 30,
    });

    expect(res.statusCode).toBe(201);
    const po = res.json();

    expect(po.status).toBe('draft');
    expect(po.supplierName).toBe('Acme Mills');
    expect(po.lines).toHaveLength(1);
    // The quantity matches what the recommendation screen showed.
    expect(po.lines[0].qtyOrdered).toBe(97);
    expect(po.lines[0].unitPrice).toBe('6.0000');
  });

  it('refuses a draft PO when nothing needs ordering', async () => {
    await receive(500);
    await sell(60);

    const res = await post('/api/reorder/draft-po', {
      warehouseId,
      supplierId,
      variantIds: [variantId],
    });

    expect(res.statusCode).toBe(400);
    expect(res.json().error.message).toContain('Nothing needs ordering');
  });
});

describe('the dashboard', () => {
  afterAll(closeApp);

  it('summarises open orders, dispatch, revenue and contribution', async () => {
    await receive(200, '6.0000');

    // One order dispatched, one left open.
    await sell(10, '20.0000');
    await post('/api/orders', {
      platformId,
      warehouseId,
      lines: [{ variantId, qtyOrdered: 5, unitPrice: '20.0000' }],
      confirm: true,
    });

    const feeType = await post('/api/fee-types', { code: 'COMMISSION', name: 'Commission' });
    await post('/api/fee-rules', {
      feeTypeId: feeType.json().id,
      scope: 'platform',
      platformId,
      basis: 'order_gross',
      method: 'percentage',
      value: '10.0000',
      effectiveFrom: '2020-01-01',
    });

    const orders = await get('/api/orders?status=dispatched');
    await post(`/api/orders/${orders.json().data[0].id}/fees`, {});

    const dashboard = await get('/api/dashboard');
    const body = dashboard.json();

    expect(body.openOrders).toBe(1);
    expect(body.unitsDispatched).toBe(10);
    expect(body.revenue).toBe('200.0000'); // 10 * 20.00
    // 200 revenue - 20 fees - 60 cogs = 120
    expect(body.estimatedContribution).toBe('120.0000');
    expect(body.ledgerDrift).toBe(0);
  });

  it('reports unmatched settlements and variances', async () => {
    await receive(200);
    await sell(10);

    await post('/api/settlements/import', {
      platformId,
      reference: 'W1',
      mapper: 'GENERIC',
      csv: [
        'external_order_id,net_amount',
        'NOT-A-REAL-ORDER,50.00',
      ].join('\n'),
    });

    const dashboard = await get('/api/dashboard');
    expect(dashboard.json().unmatchedSettlements).toBe(1);
  });

  it('surfaces ledger drift, which should always be zero', async () => {
    await receive(50);
    expect((await get('/api/dashboard')).json().ledgerDrift).toBe(0);
  });
});

describe('sales reports and CSV export', () => {
  afterAll(closeApp);

  it('groups by date with revenue, cogs and contribution', async () => {
    await receive(200, '6.0000');
    await sell(10, '20.0000');

    const res = await get('/api/reports/sales?groupBy=date');
    expect(res.statusCode).toBe(200);

    const report = res.json();
    expect(report.groupBy).toBe('date');
    expect(report.rows).toHaveLength(1);
    expect(report.rows[0]).toMatchObject({
      unitsDispatched: 10,
      revenue: '200.0000',
      cogs: '60.0000',
    });
    expect(report.totals.revenue).toBe('200.0000');
    expect(report.totals.contribution).toBe('140.0000'); // no fees computed
  });

  it('groups by product, variant and platform', async () => {
    await receive(200);
    await sell(10);

    for (const groupBy of ['product', 'variant', 'platform'] as const) {
      const res = await get(`/api/reports/sales?groupBy=${groupBy}`);
      expect(res.json().rows, groupBy).toHaveLength(1);
      expect(res.json().rows[0].unitsDispatched, groupBy).toBe(10);
    }

    const byPlatform = await get('/api/reports/sales?groupBy=platform');
    expect(byPlatform.json().rows[0].label).toBe('TikTok Shop');
  });

  it('exports CSV with a download header', async () => {
    await receive(200, '6.0000');
    await sell(10, '20.0000');

    const res = await get('/api/reports/sales?groupBy=date&format=csv');

    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toContain('text/csv');
    expect(res.headers['content-disposition']).toContain('attachment');

    const lines = res.body.trim().split('\n');
    expect(lines[0]).toBe(
      'key,label,orders,units_dispatched,revenue,cogs,fees,contribution,contribution_percent',
    );
    expect(lines).toHaveLength(3); // header, one row, totals
    expect(lines[2]).toContain('total');
  });

  it('quotes CSV fields containing commas', async () => {
    const product = await post('/api/catalog/products', {
      name: 'Socks, luxury edition',
      skuPrefix: 'LUX',
    });
    const luxVariantId = product.json().variants[0].id;

    await post('/api/inventory/receipts', {
      warehouseId,
      lines: [{ variantId: luxVariantId, qty: 20, unitCost: '5.0000' }],
    });
    const order = await post('/api/orders', {
      platformId,
      warehouseId,
      lines: [{ variantId: luxVariantId, qtyOrdered: 2, unitPrice: '30.0000' }],
      confirm: true,
    });
    await post(`/api/orders/${order.json().id}/shipments`, {
      lines: [{ orderLineId: order.json().lines[0].id, qty: 2 }],
    });

    const res = await get('/api/reports/sales?groupBy=product&format=csv');
    expect(res.body).toContain('"Socks, luxury edition"');
  });

  it('filters by date range', async () => {
    await receive(200);
    await sell(10);

    const future = await get('/api/reports/sales?groupBy=date&from=2030-01-01');
    expect(future.json().rows).toHaveLength(0);
    expect(future.json().totals.revenue).toBe('0.0000');
  });

  it('blocks a warehouse user from reports', async () => {
    const warehouseUser = await createUser([ROLES.WAREHOUSE]);
    const res = await get('/api/reports/sales', warehouseUser);
    expect(res.statusCode).toBe(403);
    expect(res.json().error.details).toEqual({ required: 'report:read' });
  });
});

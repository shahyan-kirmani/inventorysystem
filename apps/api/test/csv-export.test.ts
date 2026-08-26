import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { ROLES } from '@inventory/shared';
import { parseCsv } from '../src/lib/csv';
import { closeApp, createUser, getApp, idemKey, type TestUser } from './helpers';

/**
 * Every list endpoint that accepts `format=csv` must return the same rows the
 * JSON form returns, with the filters applied and pagination ignored — an
 * export that silently truncates to page one is worse than no export.
 */

let admin: TestUser;
let warehouseId: number;
let platformId: number;
let variantId: number;
let sku: string;

beforeEach(async () => {
  admin = await createUser([ROLES.ADMIN]);
  const app = await getApp();

  const post = async (url: string, payload: unknown) =>
    app.inject({
      method: 'POST',
      url,
      headers: { ...admin.auth, 'idempotency-key': idemKey() },
      payload: payload as never,
    });

  warehouseId = (await post('/api/catalog/warehouses', { code: 'MAIN', name: 'Main' })).json().id;

  platformId = (
    await post('/api/sales/platforms', { code: 'TIKTOK', name: 'TikTok Shop' })
  ).json().id;

  const product = await post('/api/catalog/products', {
    name: 'Socks, merino',
    skuPrefix: 'SOCKS',
    variants: [{ attributes: { Colour: 'Red' } }],
  });
  const variant = product.json().variants[0] as { id: number; sku: string };
  variantId = variant.id;
  sku = variant.sku;

  await post('/api/inventory/receipts', {
    warehouseId,
    lines: [{ variantId, qty: 25, unitCost: '4.0000' }],
    reason: 'opening stock',
  });
});

afterAll(async () => {
  await closeApp();
});

async function download(url: string, user: TestUser = admin) {
  const app = await getApp();
  const res = await app.inject({ method: 'GET', url, headers: user.auth });
  expect(res.statusCode, res.body).toBe(200);
  expect(res.headers['content-type']).toMatch(/text\/csv/);
  expect(res.headers['content-disposition']).toMatch(/^attachment; filename="/);
  return parseCsv(res.body);
}

describe('CSV exports', () => {
  it('exports stock levels with the derived quantities', async () => {
    const { headers, rows } = await download('/api/inventory/stock?format=csv');

    expect(headers).toEqual([
      'sku',
      'product',
      'variant',
      'warehouse',
      'on_hand',
      'reserved',
      'available',
      'in_transit',
      'projected',
      'avg_unit_cost',
      'stock_value',
      'updated_at',
    ]);

    const row = rows.find((r) => r.sku === sku)!;
    expect(row).toMatchObject({
      warehouse: 'MAIN',
      on_hand: '25',
      reserved: '0',
      available: '25',
      avg_unit_cost: '4.0000',
      stock_value: '100.0000',
    });
  });

  it('quotes a product name containing a comma so the file still parses', async () => {
    const { rows } = await download('/api/inventory/stock?format=csv');
    expect(rows[0]!.product).toBe('Socks, merino');
  });

  it('applies the same filters the JSON form uses', async () => {
    const empty = await download(`/api/inventory/stock?format=csv&warehouseId=${warehouseId + 999}`);
    expect(empty.rows).toEqual([]);

    const filtered = await download(`/api/inventory/stock?format=csv&warehouseId=${warehouseId}`);
    expect(filtered.rows.length).toBeGreaterThan(0);
  });

  it('ignores pagination rather than truncating to one page', async () => {
    // pageSize=1 would leave a single row if the export honoured it.
    const { rows } = await download('/api/inventory/stock?format=csv&pageSize=1');
    expect(rows.length).toBeGreaterThanOrEqual(1);

    const app = await getApp();
    const json = await app.inject({
      method: 'GET',
      url: '/api/inventory/stock?pageSize=1',
      headers: admin.auth,
    });
    expect(json.json().data).toHaveLength(1);
    expect(rows.length).toBe(json.json().meta.total);
  });

  it('exports the ledger with the after-state on each row', async () => {
    const { headers, rows } = await download('/api/inventory/ledger?format=csv');

    expect(headers).toContain('movement_type');
    expect(headers).toContain('on_hand_after');
    expect(headers).toContain('correlation_id');

    const receipt = rows.find((r) => r.movement_type === 'receipt')!;
    expect(receipt).toMatchObject({
      sku,
      warehouse: 'MAIN',
      qty_delta: '25',
      on_hand_after: '25',
      unit_cost: '4.0000',
      reason: 'opening stock',
    });
  });

  it('exports orders with money as decimal strings', async () => {
    const app = await getApp();
    await app.inject({
      method: 'POST',
      url: '/api/orders',
      headers: { ...admin.auth, 'idempotency-key': idemKey() },
      payload: {
        platformId,
        warehouseId,
        externalOrderId: 'TT-1',
        currency: 'GBP',
        lines: [{ variantId, qtyOrdered: 2, unitPrice: '12.5000' }],
      },
    });

    const { headers, rows } = await download('/api/orders?format=csv');

    expect(headers).toContain('order_number');
    expect(headers).toContain('total_cogs');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      platform: 'TIKTOK',
      external_order_id: 'TT-1',
      status: 'draft',
      order_gross: '25.0000',
      qty_ordered: '2',
    });
  });

  it('exports the contribution report with a totals row', async () => {
    const { headers, rows } = await download('/api/reports/contribution?format=csv');

    expect(headers).toEqual([
      'platform',
      'orders',
      'estimated_settlement',
      'actual_settlement',
      'variance',
      'cogs',
      'contribution',
    ]);

    const totals = rows.at(-1)!;
    expect(totals.platform).toBe('All platforms');
    // Only the totals line carries estimated and variance.
    expect(totals.estimated_settlement).not.toBe('');
  });

  it('still returns JSON when format is omitted', async () => {
    const app = await getApp();
    const res = await app.inject({
      method: 'GET',
      url: '/api/inventory/stock',
      headers: admin.auth,
    });

    expect(res.headers['content-type']).toMatch(/application\/json/);
    expect(res.json()).toHaveProperty('meta.total');
  });

  it('rejects an unknown format rather than silently returning JSON', async () => {
    const app = await getApp();
    const res = await app.inject({
      method: 'GET',
      url: '/api/inventory/stock?format=xlsx',
      headers: admin.auth,
    });
    expect(res.statusCode).toBe(400);
  });

  it('enforces the same permission as the JSON form', async () => {
    const app = await getApp();
    const warehouse = await createUser([ROLES.WAREHOUSE]);

    const stock = await app.inject({
      method: 'GET',
      url: '/api/inventory/stock?format=csv',
      headers: warehouse.auth,
    });
    expect(stock.statusCode).toBe(200);

    // The warehouse role has no report:read.
    const contribution = await app.inject({
      method: 'GET',
      url: '/api/reports/contribution?format=csv',
      headers: warehouse.auth,
    });
    expect(contribution.statusCode).toBe(403);
  });
});

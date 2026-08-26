import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { ROLES, type Paginated, type VariantSearchRow } from '@inventory/shared';
import { closeApp, createUser, getApp, idemKey, type TestUser } from '../../../test/helpers';

/**
 * The flat variant picker behind order entry and the stock forms.
 *
 * Its two jobs beyond searching: show what is *available* in a warehouse, and
 * show what a platform lists the variant at — each only to a caller allowed to
 * see it.
 */

let admin: TestUser;
let warehouseId: number;
let platformId: number;
let redSku: string;
let redVariantId: number;
let blueSku: string;

beforeEach(async () => {
  admin = await createUser([ROLES.ADMIN]);
  const app = await getApp();

  const post = (url: string, payload: unknown, user: TestUser = admin) =>
    app.inject({
      method: 'POST',
      url,
      headers: { ...user.auth, 'idempotency-key': idemKey() },
      payload: payload as never,
    });

  warehouseId = (await post('/api/catalog/warehouses', { code: 'MAIN', name: 'Main' })).json().id;
  platformId = (await post('/api/sales/platforms', { code: 'TIKTOK', name: 'TikTok' })).json().id;

  const product = await post('/api/catalog/products', {
    name: 'Merino Wool Socks',
    skuPrefix: 'SOCKS',
    variants: [{ attributes: { Colour: 'Red' } }, { attributes: { Colour: 'Blue' } }],
  });
  const variants = product.json().variants as { id: number; sku: string }[];
  redVariantId = variants[0]!.id;
  redSku = variants[0]!.sku;
  blueSku = variants[1]!.sku;

  // Red is stocked and listed; blue is neither.
  await post('/api/inventory/receipts', {
    warehouseId,
    lines: [{ variantId: redVariantId, qty: 10, unitCost: '5.0000' }],
    reason: 'test stock',
  });
  await post('/api/sales/listings', {
    variantId: redVariantId,
    platformId,
    price: '14.9900',
  });
});

afterAll(async () => {
  await closeApp();
});

async function search(query: string, user: TestUser = admin) {
  const app = await getApp();
  const res = await app.inject({
    method: 'GET',
    url: `/api/catalog/variants?${query}`,
    headers: user.auth,
  });
  expect(res.statusCode, res.body).toBe(200);
  return res.json() as Paginated<VariantSearchRow>;
}

describe('variant search', () => {
  it('finds a variant by SKU, by product name and by barcode', async () => {
    expect((await search(`search=${redSku}`)).data[0]!.sku).toBe(redSku);
    expect((await search('search=Merino')).meta.total).toBe(2);
    expect((await search('search=Wool Socks')).meta.total).toBe(2);
  });

  it('returns nothing rather than everything for a term that matches nothing', async () => {
    expect((await search('search=zzzznothing')).data).toEqual([]);
  });

  /* ------------------------------------------------------------ enrichment */

  it('adds available stock for the warehouse asked about', async () => {
    const { data } = await search(`search=Merino&warehouseId=${warehouseId}`);
    const red = data.find((v) => v.sku === redSku)!;

    expect(red).toMatchObject({ onHand: 10, reserved: 0, available: 10 });
  });

  it('reads a never-stocked variant as zero, not as missing', async () => {
    // The picker must still offer it — you can draft an order for stock you
    // have not received yet.
    const { data } = await search(`search=Merino&warehouseId=${warehouseId}`);
    const blue = data.find((v) => v.sku === blueSku)!;

    expect(blue).toMatchObject({ onHand: 0, reserved: 0, available: 0 });
  });

  it('subtracts reservations, because available is what gates a confirm', async () => {
    const app = await getApp();
    await app.inject({
      method: 'POST',
      url: '/api/inventory/reservations',
      headers: { ...admin.auth, 'idempotency-key': idemKey() },
      payload: {
        variantId: redVariantId,
        warehouseId,
        qty: 4,
        refType: 'test',
        refId: 'r-1',
      },
    });

    const { data } = await search(`search=${redSku}&warehouseId=${warehouseId}`);
    expect(data[0]).toMatchObject({ onHand: 10, reserved: 4, available: 6 });
  });

  it('adds the listing price for the platform asked about', async () => {
    const { data } = await search(`search=Merino&platformId=${platformId}`);

    expect(data.find((v) => v.sku === redSku)).toMatchObject({
      listingPrice: '14.9900',
      listingCurrency: 'GBP',
    });
    // Blue has no listing on this platform, so there is nothing to pre-fill.
    expect(data.find((v) => v.sku === blueSku)).toMatchObject({
      listingId: null,
      listingPrice: null,
    });
  });

  it('leaves both enrichments null when neither id is supplied', async () => {
    const { data } = await search('search=Merino');
    expect(data[0]).toMatchObject({ available: null, listingPrice: null });
  });

  /* ----------------------------------------------------------- permissions */

  it('gives a warehouse operator quantities but not prices', async () => {
    const warehouse = await createUser([ROLES.WAREHOUSE]);
    const { data } = await search(
      `search=${redSku}&warehouseId=${warehouseId}&platformId=${platformId}`,
      warehouse,
    );

    expect(data[0]!.available).toBe(10);
    // The role holds stock:read but not listing:read.
    expect(data[0]!.listingPrice).toBeNull();
  });

  it('gives a finance user prices, and stock, matching their read access', async () => {
    const finance = await createUser([ROLES.FINANCE]);
    const { data } = await search(
      `search=${redSku}&warehouseId=${warehouseId}&platformId=${platformId}`,
      finance,
    );

    expect(data[0]!.listingPrice).toBe('14.9900');
    expect(data[0]!.available).toBe(10);
  });

  it('requires catalog:read', async () => {
    const app = await getApp();
    const noAccess = await createUser([]);
    const res = await app.inject({
      method: 'GET',
      url: '/api/catalog/variants?search=Merino',
      headers: noAccess.auth,
    });
    expect(res.statusCode).toBe(403);
  });

  /* --------------------------------------------------------------- archive */

  it('hides archived variants from the picker by default', async () => {
    const app = await getApp();
    await app.inject({
      method: 'POST',
      url: `/api/catalog/variants/${redVariantId}/archive`,
      headers: { ...admin.auth, 'idempotency-key': idemKey() },
    });

    expect((await search('search=Merino')).meta.total).toBe(1);
    expect((await search('search=Merino&includeArchived=true')).meta.total).toBe(2);
  });
});

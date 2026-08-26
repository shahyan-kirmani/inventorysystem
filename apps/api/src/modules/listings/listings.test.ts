import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { ROLES } from '@inventory/shared';
import { closeApp, createUser, getApp, idemKey, type TestUser } from '../../../test/helpers';

let admin: TestUser;
let variantId: number;
let warehouseId: number;
let supplierId: number;
let tiktokId: number;
let ebayId: number;
let websiteId: number;

async function post(url: string, payload: unknown, user: TestUser = admin) {
  const app = await getApp();
  return app.inject({
    method: 'POST',
    url,
    headers: { ...user.auth, 'idempotency-key': idemKey() },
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

async function makePlatform(code: string, name: string, sortOrder = 0) {
  const res = await post('/api/sales/platforms', { code, name, sortOrder });
  expect(res.statusCode, `create platform ${code}`).toBe(201);
  return res.json().id as number;
}

/** A cost build-up giving the variant a landed cost of exactly 10.4000. */
async function givenLandedCost() {
  const packaging = await post('/api/costing/component-types', {
    code: 'PACKAGING',
    name: 'Packaging',
    allocation: 'per_unit',
  });

  await post('/api/costing/variant-costs', {
    variantId,
    supplierId,
    supplierUnitPrice: '10.0000',
    defaultOrderQty: 100,
    effectiveFrom: '2026-01-01',
    lines: [{ componentTypeId: packaging.json().id, value: '0.4000' }],
  });
}

beforeEach(async () => {
  admin = await createUser([ROLES.ADMIN]);

  const warehouse = await post('/api/catalog/warehouses', { code: 'MAIN', name: 'Main' });
  warehouseId = warehouse.json().id;

  const supplier = await post('/api/costing/suppliers', { code: 'ACME', name: 'Acme Mills' });
  supplierId = supplier.json().id;

  const product = await post('/api/catalog/products', {
    name: 'Merino Wool Socks',
    skuPrefix: 'SOCKS',
  });
  variantId = product.json().variants[0].id;

  tiktokId = await makePlatform('TIKTOK', 'TikTok Shop', 1);
  ebayId = await makePlatform('EBAY', 'eBay', 2);
  websiteId = await makePlatform('WEB', 'Website', 3);
});

/**
 * Phase 5 acceptance: one variant listed on three platforms at three prices,
 * each showing its own margin.
 */
describe('ACCEPTANCE: one variant on three platforms, three margins', () => {
  afterAll(closeApp);

  it('shows a distinct margin per channel against landed cost', async () => {
    await givenLandedCost(); // landed unit cost = 10.4000

    for (const [platformId, price] of [
      [tiktokId, '14.9900'],
      [ebayId, '16.5000'],
      [websiteId, '19.9900'],
    ] as const) {
      const res = await post('/api/sales/listings', {
        variantId,
        platformId,
        price,
        status: 'active',
      });
      expect(res.statusCode).toBe(201);
    }

    const res = await get(`/api/sales/variants/${variantId}/channels`);
    expect(res.statusCode).toBe(200);

    const matrix = res.json();
    expect(matrix.landedUnitCost).toBe('10.4000');
    expect(matrix.rows).toHaveLength(3);

    const byCode = Object.fromEntries(
      matrix.rows.map((row: { platformCode: string }) => [row.platformCode, row]),
    );

    // Each channel carries its own price and its own margin.
    expect(byCode.TIKTOK).toMatchObject({
      price: '14.9900',
      marginBeforeFees: '4.5900',
      marginPercentBeforeFees: '30.62',
      markupPercent: '44.13',
    });
    expect(byCode.EBAY).toMatchObject({
      price: '16.5000',
      marginBeforeFees: '6.1000',
      marginPercentBeforeFees: '36.97',
    });
    expect(byCode.WEB).toMatchObject({
      price: '19.9900',
      marginBeforeFees: '9.5900',
      marginPercentBeforeFees: '47.97',
    });

    // Three genuinely different margins, not one number repeated.
    const margins = matrix.rows.map((r: { marginBeforeFees: string }) => r.marginBeforeFees);
    expect(new Set(margins).size).toBe(3);
  });

  it('orders the matrix by the platform sort order', async () => {
    await givenLandedCost();
    for (const platformId of [websiteId, tiktokId, ebayId]) {
      await post('/api/sales/listings', { variantId, platformId, price: '10.0000' });
    }

    const res = await get(`/api/sales/variants/${variantId}/channels`);
    expect(res.json().rows.map((r: { platformCode: string }) => r.platformCode)).toEqual([
      'TIKTOK',
      'EBAY',
      'WEB',
    ]);
  });

  it('reports moving-average cost alongside, but never uses it in the margin', async () => {
    await givenLandedCost();
    await post('/api/inventory/receipts', {
      warehouseId,
      lines: [{ variantId, qty: 10, unitCost: '6.0000' }],
    });
    await post('/api/sales/listings', { variantId, platformId: tiktokId, price: '20.0000' });

    const matrix = (await get(`/api/sales/variants/${variantId}/channels`)).json();

    expect(matrix.weightedAverageUnitCost).toBe('6.0000');
    // Margin is measured against landed cost (10.40), not the average (6.00).
    expect(matrix.rows[0].marginBeforeFees).toBe('9.6000');
  });

  it('returns null margins when no cost build-up covers the variant', async () => {
    await post('/api/sales/listings', { variantId, platformId: tiktokId, price: '20.0000' });

    const matrix = (await get(`/api/sales/variants/${variantId}/channels`)).json();

    expect(matrix.landedUnitCost).toBeNull();
    expect(matrix.rows[0].marginBeforeFees).toBeNull();
    expect(matrix.rows[0].marginPercentBeforeFees).toBeNull();
    // The price is still reported — only the comparison is missing.
    expect(matrix.rows[0].price).toBe('20.0000');
  });

  it('suppresses the margin when the listing currency differs from the cost currency', async () => {
    await givenLandedCost(); // priced in GBP

    await post('/api/sales/listings', {
      variantId,
      platformId: tiktokId,
      price: '17.9900',
      currency: 'EUR',
    });

    const matrix = (await get(`/api/sales/variants/${variantId}/channels`)).json();
    const row = matrix.rows[0];

    // Comparing EUR against GBP would be a confident, meaningless number.
    expect(row.currencyMismatch).toBe(true);
    expect(row.marginBeforeFees).toBeNull();
    expect(row.price).toBe('17.9900');
    expect(row.currency).toBe('EUR');
  });

  it('recalculates margins when the quantity changes the landed cost', async () => {
    const freight = await post('/api/costing/component-types', {
      code: 'FREIGHT',
      name: 'Freight',
      allocation: 'per_order',
    });
    await post('/api/costing/variant-costs', {
      variantId,
      supplierId,
      supplierUnitPrice: '10.0000',
      defaultOrderQty: 100,
      effectiveFrom: '2026-01-01',
      lines: [{ componentTypeId: freight.json().id, value: '500.0000' }],
    });
    await post('/api/sales/listings', { variantId, platformId: tiktokId, price: '20.0000' });

    // 500 / 100 = 5.00 freight -> landed 15.00 -> margin 5.00
    const atDefault = (await get(`/api/sales/variants/${variantId}/channels`)).json();
    expect(atDefault.landedUnitCost).toBe('15.0000');
    expect(atDefault.rows[0].marginBeforeFees).toBe('5.0000');

    // 500 / 500 = 1.00 freight -> landed 11.00 -> margin 9.00
    const atScale = (
      await get(`/api/sales/variants/${variantId}/channels?quantity=500`)
    ).json();
    expect(atScale.landedUnitCost).toBe('11.0000');
    expect(atScale.rows[0].marginBeforeFees).toBe('9.0000');
  });
});

describe('platforms', () => {
  afterAll(closeApp);

  it('rejects a duplicate platform code', async () => {
    const res = await post('/api/sales/platforms', { code: 'TIKTOK', name: 'Duplicate' });
    expect(res.statusCode).toBe(409);
  });

  it('refuses to archive a platform with active listings', async () => {
    await post('/api/sales/listings', {
      variantId,
      platformId: tiktokId,
      price: '10.0000',
      status: 'active',
    });

    const res = await post(`/api/sales/platforms/${tiktokId}/archive`, {});

    expect(res.statusCode).toBe(400);
    expect(res.json().error.message).toContain('End or pause the active listings');
  });

  it('allows archiving once listings are ended', async () => {
    const listing = await post('/api/sales/listings', {
      variantId,
      platformId: tiktokId,
      price: '10.0000',
      status: 'active',
    });
    await patch(`/api/sales/listings/${listing.json().id}`, { status: 'ended' });

    const res = await post(`/api/sales/platforms/${tiktokId}/archive`, {});
    expect(res.statusCode).toBe(200);
    expect(res.json().isArchived).toBe(true);
  });

  it('refuses to list on an archived platform', async () => {
    await post(`/api/sales/platforms/${tiktokId}/archive`, {});

    const res = await post('/api/sales/listings', {
      variantId,
      platformId: tiktokId,
      price: '10.0000',
    });

    expect(res.statusCode).toBe(400);
    expect(res.json().error.message).toContain('archived platform');
  });
});

describe('listings', () => {
  afterAll(closeApp);

  it('inherits the platform currency when none is given', async () => {
    const platform = await post('/api/sales/platforms', {
      code: 'EU',
      name: 'European store',
      currency: 'EUR',
    });

    const res = await post('/api/sales/listings', {
      variantId,
      platformId: platform.json().id,
      price: '20.0000',
    });

    expect(res.json().currency).toBe('EUR');
  });

  it('builds the listing url from the platform template', async () => {
    const platform = await post('/api/sales/platforms', {
      code: 'EBAY2',
      name: 'eBay UK',
      listingUrlTemplate: 'https://www.ebay.co.uk/itm/{id}',
    });

    const res = await post('/api/sales/listings', {
      variantId,
      platformId: platform.json().id,
      externalListingId: '123456789',
      price: '20.0000',
    });

    expect(res.json().url).toBe('https://www.ebay.co.uk/itm/123456789');
  });

  it('rejects a duplicate external listing id on one platform', async () => {
    await post('/api/sales/listings', {
      variantId,
      platformId: tiktokId,
      externalListingId: 'ABC123',
      price: '10.0000',
    });

    const res = await post('/api/sales/listings', {
      variantId,
      platformId: tiktokId,
      externalListingId: 'ABC123',
      price: '12.0000',
    });

    expect(res.statusCode).toBe(409);
    expect(res.json().error.message).toContain('already uses that listing id');
  });

  it('allows the same external id on a different platform', async () => {
    await post('/api/sales/listings', {
      variantId,
      platformId: tiktokId,
      externalListingId: 'ABC123',
      price: '10.0000',
    });

    const res = await post('/api/sales/listings', {
      variantId,
      platformId: ebayId,
      externalListingId: 'ABC123',
      price: '12.0000',
    });

    expect(res.statusCode).toBe(201);
  });

  it('allows many draft listings with no external id', async () => {
    // MySQL permits duplicate NULLs in a unique index — deliberately relied on.
    const first = await post('/api/sales/listings', {
      variantId,
      platformId: tiktokId,
      price: '10.0000',
    });
    const second = await post('/api/sales/listings', {
      variantId,
      platformId: tiktokId,
      price: '12.0000',
    });

    expect(first.statusCode).toBe(201);
    expect(second.statusCode).toBe(201);
  });

  it('rejects a duplicate platform sku on one platform', async () => {
    await post('/api/sales/listings', {
      variantId,
      platformId: tiktokId,
      platformSku: 'TT-SOCK-01',
      price: '10.0000',
    });

    const res = await post('/api/sales/listings', {
      variantId,
      platformId: tiktokId,
      platformSku: 'TT-SOCK-01',
      price: '12.0000',
    });

    expect(res.statusCode).toBe(409);
    expect(res.json().error.message).toContain('already uses that SKU');
  });

  it('stamps listedAt when a listing goes active and endedAt when it ends', async () => {
    const created = await post('/api/sales/listings', {
      variantId,
      platformId: tiktokId,
      price: '10.0000',
    });
    expect(created.json().listedAt).toBeNull();

    const activated = await patch(`/api/sales/listings/${created.json().id}`, {
      status: 'active',
    });
    expect(activated.json().listedAt).not.toBeNull();

    const ended = await patch(`/api/sales/listings/${created.json().id}`, { status: 'ended' });
    expect(ended.json().endedAt).not.toBeNull();
  });

  it('refuses to revive an ended listing', async () => {
    const created = await post('/api/sales/listings', {
      variantId,
      platformId: tiktokId,
      price: '10.0000',
      status: 'active',
    });
    await patch(`/api/sales/listings/${created.json().id}`, { status: 'ended' });

    const res = await patch(`/api/sales/listings/${created.json().id}`, { status: 'active' });

    expect(res.statusCode).toBe(422);
    expect(res.json().error.code).toBe('INVALID_STATE_TRANSITION');
  });

  it('refuses to list an archived variant', async () => {
    // This is the product's only variant, so it retires by archiving the
    // product, which cascades to the variant (phase 1 rule).
    const product = await post('/api/catalog/products', {
      name: 'Discontinued Socks',
      skuPrefix: 'DISC',
    });
    const discontinuedVariantId = product.json().variants[0].id;
    const archived = await post(`/api/catalog/products/${product.json().id}/archive`, {});
    expect(archived.statusCode).toBe(200);

    const res = await post('/api/sales/listings', {
      variantId: discontinuedVariantId,
      platformId: tiktokId,
      price: '10.0000',
    });

    expect(res.statusCode).toBe(400);
    expect(res.json().error.message).toContain('archived variant');
  });

  it('filters listings by platform and status', async () => {
    await post('/api/sales/listings', {
      variantId,
      platformId: tiktokId,
      price: '10.0000',
      status: 'active',
    });
    await post('/api/sales/listings', { variantId, platformId: ebayId, price: '12.0000' });

    const byPlatform = await get(`/api/sales/listings?platformId=${tiktokId}`);
    expect(byPlatform.json().meta.total).toBe(1);

    const byStatus = await get('/api/sales/listings?status=draft');
    expect(byStatus.json().meta.total).toBe(1);
    expect(byStatus.json().data[0].platformCode).toBe('EBAY');
  });
});

describe('bulk price update', () => {
  afterAll(closeApp);

  async function threeListings() {
    const ids: number[] = [];
    for (const [platformId, price] of [
      [tiktokId, '10.0000'],
      [ebayId, '20.0000'],
      [websiteId, '30.0000'],
    ] as const) {
      const res = await post('/api/sales/listings', {
        variantId,
        platformId,
        price,
        status: 'active',
      });
      ids.push(res.json().id);
    }
    return ids;
  }

  it('sets an absolute price across the selection', async () => {
    const ids = await threeListings();

    const res = await post('/api/sales/listings/bulk-price', {
      listingIds: ids,
      price: '25.0000',
    });

    expect(res.json().updated).toBe(3);
    expect(res.json().changes.every((c: { newPrice: string }) => c.newPrice === '25.0000')).toBe(
      true,
    );

    const listings = await get(`/api/sales/listings?variantId=${variantId}`);
    expect(listings.json().data.every((l: { price: string }) => l.price === '25.0000')).toBe(true);
  });

  it('applies a percentage adjustment to each current price', async () => {
    const ids = await threeListings();

    const res = await post('/api/sales/listings/bulk-price', {
      listingIds: ids,
      adjustPercent: 10,
    });

    expect(res.json().changes.map((c: { newPrice: string }) => c.newPrice)).toEqual([
      '11.0000',
      '22.0000',
      '33.0000',
    ]);
  });

  it('applies a flat amount adjustment, including a reduction', async () => {
    const ids = await threeListings();

    const res = await post('/api/sales/listings/bulk-price', {
      listingIds: ids,
      adjustAmount: '-2.5000',
    });

    expect(res.json().changes.map((c: { newPrice: string }) => c.newPrice)).toEqual([
      '7.5000',
      '17.5000',
      '27.5000',
    ]);
  });

  it('clamps to a minimum price and reports which rows were clamped', async () => {
    const ids = await threeListings();

    const res = await post('/api/sales/listings/bulk-price', {
      listingIds: ids,
      adjustPercent: -50,
      minPrice: '12.0000',
    });

    const changes = res.json().changes;
    expect(changes[0]).toMatchObject({ newPrice: '12.0000', clampedToMinimum: true });
    expect(changes[1]).toMatchObject({ newPrice: '12.0000', clampedToMinimum: true });
    expect(changes[2]).toMatchObject({ newPrice: '15.0000', clampedToMinimum: false });
  });

  it('writes nothing on a dry run', async () => {
    const ids = await threeListings();

    const res = await post('/api/sales/listings/bulk-price', {
      listingIds: ids,
      adjustPercent: 50,
      dryRun: true,
    });

    expect(res.json().dryRun).toBe(true);
    expect(res.json().updated).toBe(0);
    expect(res.json().changes[0].newPrice).toBe('15.0000');

    const listings = await get(`/api/sales/listings?variantId=${variantId}`);
    expect(listings.json().data.find((l: { id: number }) => l.id === ids[0])!.price).toBe(
      '10.0000',
    );
  });

  it('selects every listing on a platform when no ids are given', async () => {
    await threeListings();

    const res = await post('/api/sales/listings/bulk-price', {
      platformId: tiktokId,
      price: '9.9900',
    });

    expect(res.json().updated).toBe(1);
    expect(res.json().changes[0].platformCode).toBe('TIKTOK');
  });

  it('rejects an adjustment that would make a price negative', async () => {
    const ids = await threeListings();

    const res = await post('/api/sales/listings/bulk-price', {
      listingIds: ids,
      adjustAmount: '-15.0000',
    });

    expect(res.statusCode).toBe(400);
    expect(res.json().error.message).toContain('negative');

    const listings = await get(`/api/sales/listings?variantId=${variantId}`);
    expect(listings.json().data.find((l: { id: number }) => l.id === ids[0])!.price).toBe(
      '10.0000',
    );
  });

  it('requires exactly one pricing mode', async () => {
    const ids = await threeListings();

    const both = await post('/api/sales/listings/bulk-price', {
      listingIds: ids,
      price: '10.0000',
      adjustPercent: 10,
    });
    expect(both.statusCode).toBe(400);

    const neither = await post('/api/sales/listings/bulk-price', { listingIds: ids });
    expect(neither.statusCode).toBe(400);
  });

  it('404s when the selection matches nothing', async () => {
    const res = await post('/api/sales/listings/bulk-price', {
      listingIds: [9999],
      price: '10.0000',
    });
    expect(res.statusCode).toBe(404);
  });
});

describe('permissions and auditing', () => {
  afterAll(closeApp);

  it('lets a finance user read listings but not change them', async () => {
    const finance = await createUser([ROLES.FINANCE]);

    expect((await get('/api/sales/listings', finance)).statusCode).toBe(200);

    const res = await post(
      '/api/sales/listings',
      { variantId, platformId: tiktokId, price: '10.0000' },
      finance,
    );
    expect(res.statusCode).toBe(403);
    expect(res.json().error.details).toEqual({ required: 'listing:write' });
  });

  it('blocks a warehouse user from listings entirely', async () => {
    const warehouseUser = await createUser([ROLES.WAREHOUSE]);
    const res = await get('/api/sales/listings', warehouseUser);
    expect(res.statusCode).toBe(403);
  });

  it('audits a bulk price change with every before and after price', async () => {
    const listing = await post('/api/sales/listings', {
      variantId,
      platformId: tiktokId,
      price: '10.0000',
    });

    await post('/api/sales/listings/bulk-price', {
      listingIds: [listing.json().id],
      price: '15.0000',
    });

    const audit = await get('/api/admin/audit-logs?entityType=listing_bulk_price');
    expect(audit.json().meta.total).toBe(1);
    expect(audit.json().data[0].after.changes[0]).toMatchObject({
      oldPrice: '10.0000',
      newPrice: '15.0000',
    });
  });

  it('requires an Idempotency-Key on listing mutations', async () => {
    const app = await getApp();
    const res = await app.inject({
      method: 'POST',
      url: '/api/sales/listings',
      headers: admin.auth,
      payload: { variantId, platformId: tiktokId, price: '10.0000' },
    });

    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe('IDEMPOTENCY_KEY_REQUIRED');
  });
});

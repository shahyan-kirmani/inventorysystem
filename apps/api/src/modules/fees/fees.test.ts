import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { ROLES } from '@inventory/shared';
import { closeApp, createUser, getApp, idemKey, type TestUser } from '../../../test/helpers';

let admin: TestUser;
let tiktokId: number;
let ebayId: number;
let warehouseId: number;
let variantId: number;
let categoryId: number;
let productId: number;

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

async function makeFeeType(code: string, isDeduction = true) {
  const res = await post('/api/fee-types', { code, name: code, isDeduction });
  expect(res.statusCode, JSON.stringify(res.json())).toBe(201);
  return res.json().id as number;
}

async function makeRule(overrides: Record<string, unknown>) {
  const res = await post('/api/fee-rules', {
    platformId: tiktokId,
    scope: 'platform',
    basis: 'order_gross',
    method: 'percentage',
    value: '10.0000',
    effectiveFrom: '2026-01-01',
    ...overrides,
  });
  expect(res.statusCode, JSON.stringify(res.json())).toBe(201);
  return res.json();
}

/** A dispatched order worth 100.00 gross on TikTok. */
async function orderWorth100(platformId = tiktokId, extra: Record<string, unknown> = {}) {
  await post('/api/inventory/receipts', {
    warehouseId,
    lines: [{ variantId, qty: 50, unitCost: '6.0000' }],
  });

  const res = await post('/api/orders', {
    platformId,
    warehouseId,
    lines: [{ variantId, qtyOrdered: 5, unitPrice: '20.0000' }],
    confirm: true,
    placedAt: '2026-06-15T10:00:00Z',
    ...extra,
  });
  expect(res.statusCode, JSON.stringify(res.json())).toBe(201);
  return res.json();
}

beforeEach(async () => {
  admin = await createUser([ROLES.ADMIN]);

  const warehouse = await post('/api/catalog/warehouses', { code: 'MAIN', name: 'Main' });
  warehouseId = warehouse.json().id;

  const category = await post('/api/catalog/categories', { name: 'Clothing' });
  categoryId = category.json().id;

  const tiktok = await post('/api/sales/platforms', { code: 'TIKTOK', name: 'TikTok Shop' });
  tiktokId = tiktok.json().id;
  const ebay = await post('/api/sales/platforms', { code: 'EBAY', name: 'eBay' });
  ebayId = ebay.json().id;

  const product = await post('/api/catalog/products', {
    name: 'Merino Wool Socks',
    skuPrefix: 'SOCKS',
    categoryId,
  });
  productId = product.json().id;
  variantId = product.json().variants[0].id;
});

/**
 * Phase 8 acceptance criteria, verbatim.
 */
describe('ACCEPTANCE 8: the fee engine', () => {
  afterAll(closeApp);

  it('a TikTok order shows a line-by-line deduction breakdown', async () => {
    const commission = await makeFeeType('COMMISSION');
    const payment = await makeFeeType('PAYMENT');
    const fulfilment = await makeFeeType('FULFILMENT');

    await makeRule({ feeTypeId: commission, priority: 10, value: '8.0000' });
    await makeRule({
      feeTypeId: payment,
      priority: 20,
      basis: 'order_gross',
      method: 'percentage',
      value: '2.9000',
    });
    await makeRule({
      feeTypeId: fulfilment,
      priority: 30,
      basis: 'flat',
      method: 'fixed',
      value: '0.3000',
    });

    const order = await orderWorth100();
    const computed = await post(`/api/orders/${order.id}/fees`, {});

    expect(computed.statusCode).toBe(201);
    const payout = computed.json();

    expect(payout.fees).toHaveLength(3);
    expect(payout.fees.map((f: { feeCode: string }) => f.feeCode)).toEqual([
      'COMMISSION',
      'PAYMENT',
      'FULFILMENT',
    ]);

    // Each line shows what it was charged on and what it cost.
    expect(payout.fees[0]).toMatchObject({
      feeCode: 'COMMISSION',
      basis: 'order_gross',
      method: 'percentage',
      ruleValue: '8.0000',
      basisAmount: '100.0000',
      amount: '8.0000',
      sequence: 0,
    });
    expect(payout.fees[1]).toMatchObject({ amount: '2.9000', sequence: 1 });
    expect(payout.fees[2]).toMatchObject({ amount: '0.3000', sequence: 2 });

    expect(payout.totalFees).toBe('11.2000');
    expect(payout.estimatedSettlement).toBe('88.8000'); // 100 - 11.20
    // 5 units at a 6.00 average cost.
    expect(payout.totalCogs).toBe('0.0000'); // nothing dispatched yet
    expect(payout.feesComputed).toBe(true);
  });

  it("editing a rule's value leaves already-computed order_fees untouched", async () => {
    const commission = await makeFeeType('COMMISSION');
    const rule = await makeRule({ feeTypeId: commission, value: '8.0000' });

    const order = await orderWorth100();
    await post(`/api/orders/${order.id}/fees`, {});

    const before = await get(`/api/orders/${order.id}/payout`);
    expect(before.json().fees[0].amount).toBe('8.0000');
    expect(before.json().estimatedSettlement).toBe('92.0000');

    // Triple the commission.
    const updated = await patch(`/api/fee-rules/${rule.id}`, { value: '24.0000' });
    expect(updated.json().value).toBe('24.0000');

    // Hard rule 9: the past order's numbers do not move.
    const after = await get(`/api/orders/${order.id}/payout`);
    expect(after.json().fees[0].amount).toBe('8.0000');
    expect(after.json().fees[0].ruleValue).toBe('8.0000'); // snapshot, not a join
    expect(after.json().estimatedSettlement).toBe('92.0000');

    // A NEW order gets the new rate.
    const next = await orderWorth100();
    await post(`/api/orders/${next.id}/fees`, {});
    expect((await get(`/api/orders/${next.id}/payout`)).json().fees[0].amount).toBe('24.0000');
  });

  it('a rule effective from tomorrow does not apply to today\'s orders', async () => {
    const commission = await makeFeeType('COMMISSION');

    // In force for the order's placed date of 2026-06-15.
    await makeRule({ feeTypeId: commission, value: '8.0000', effectiveFrom: '2026-01-01' });

    const future = await makeFeeType('FUTURE_LEVY');
    await makeRule({
      feeTypeId: future,
      value: '50.0000',
      effectiveFrom: '2026-12-01', // after the order date
    });

    const order = await orderWorth100();
    await post(`/api/orders/${order.id}/fees`, {});

    const payout = await get(`/api/orders/${order.id}/payout`);
    expect(payout.json().fees).toHaveLength(1);
    expect(payout.json().fees[0].feeCode).toBe('COMMISSION');
    expect(payout.json().totalFees).toBe('8.0000');
  });
});

describe('scope resolution against real data', () => {
  afterAll(closeApp);

  it('a variant rule beats a platform rule of the same fee type', async () => {
    const commission = await makeFeeType('COMMISSION');
    await makeRule({ feeTypeId: commission, scope: 'platform', value: '10.0000' });
    await makeRule({
      feeTypeId: commission,
      scope: 'variant',
      variantId,
      value: '4.0000',
    });

    const order = await orderWorth100();
    await post(`/api/orders/${order.id}/fees`, {});

    const payout = await get(`/api/orders/${order.id}/payout`);
    expect(payout.json().fees).toHaveLength(1);
    expect(payout.json().fees[0]).toMatchObject({ scope: 'variant', amount: '4.0000' });
  });

  it('a category rule applies to products filed beneath it', async () => {
    const commission = await makeFeeType('COMMISSION');
    await makeRule({ feeTypeId: commission, scope: 'platform', value: '10.0000' });
    await makeRule({
      feeTypeId: commission,
      scope: 'category',
      categoryId,
      value: '6.0000',
    });

    const order = await orderWorth100();
    await post(`/api/orders/${order.id}/fees`, {});

    expect((await get(`/api/orders/${order.id}/payout`)).json().fees[0]).toMatchObject({
      scope: 'category',
      amount: '6.0000',
    });
  });

  it('a rule on a parent category reaches a product in a child category', async () => {
    const child = await post('/api/catalog/categories', { name: 'Socks', parentId: categoryId });
    const product = await post('/api/catalog/products', {
      name: 'Child product',
      skuPrefix: 'CHILD',
      categoryId: child.json().id,
    });
    const childVariantId = product.json().variants[0].id;

    const commission = await makeFeeType('COMMISSION');
    await makeRule({ feeTypeId: commission, scope: 'category', categoryId, value: '6.0000' });

    await post('/api/inventory/receipts', {
      warehouseId,
      lines: [{ variantId: childVariantId, qty: 20, unitCost: '5.0000' }],
    });
    const order = await post('/api/orders', {
      platformId: tiktokId,
      warehouseId,
      lines: [{ variantId: childVariantId, qtyOrdered: 5, unitPrice: '20.0000' }],
      confirm: true,
      placedAt: '2026-06-15T10:00:00Z',
    });

    await post(`/api/orders/${order.json().id}/fees`, {});

    const payout = await get(`/api/orders/${order.json().id}/payout`);
    expect(payout.json().fees).toHaveLength(1);
    expect(payout.json().fees[0].amount).toBe('6.0000');
  });

  it('a product rule beats a category rule', async () => {
    const commission = await makeFeeType('COMMISSION');
    await makeRule({ feeTypeId: commission, scope: 'category', categoryId, value: '6.0000' });
    await makeRule({ feeTypeId: commission, scope: 'product', productId, value: '3.0000' });

    const order = await orderWorth100();
    await post(`/api/orders/${order.id}/fees`, {});

    expect((await get(`/api/orders/${order.id}/payout`)).json().fees[0]).toMatchObject({
      scope: 'product',
      amount: '3.0000',
    });
  });

  it('charges an item_price rule only on the lines its scope covers', async () => {
    // A second product, in no category, on the same order.
    const other = await post('/api/catalog/products', {
      name: 'Unrelated product',
      skuPrefix: 'OTHER',
    });
    const otherVariantId = other.json().variants[0].id;

    await post('/api/inventory/receipts', {
      warehouseId,
      lines: [
        { variantId, qty: 50, unitCost: '6.0000' },
        { variantId: otherVariantId, qty: 50, unitCost: '6.0000' },
      ],
    });

    const commission = await makeFeeType('COMMISSION');
    // Scoped to the FIRST product only, charged on the item price.
    await makeRule({
      feeTypeId: commission,
      scope: 'product',
      productId,
      basis: 'item_price',
      method: 'percentage',
      value: '10.0000',
    });

    const order = await post('/api/orders', {
      platformId: tiktokId,
      warehouseId,
      lines: [
        { variantId, qtyOrdered: 5, unitPrice: '20.0000' }, // 100.00, in scope
        { variantId: otherVariantId, qtyOrdered: 5, unitPrice: '40.0000' }, // 200.00, not
      ],
      confirm: true,
      placedAt: '2026-06-15T10:00:00Z',
    });

    await post(`/api/orders/${order.json().id}/fees`, {});
    const payout = await get(`/api/orders/${order.json().id}/payout`);

    // 10% of the scoped line's 100.00, NOT of the order's 300.00 gross.
    expect(payout.json().fees[0].basisAmount).toBe('100.0000');
    expect(payout.json().fees[0].amount).toBe('10.0000');
  });

  it("charges a category-scoped item_price rule only on that category's lines", async () => {
    const other = await post('/api/catalog/products', {
      name: 'Uncategorised product',
      skuPrefix: 'UNCAT',
    });
    const otherVariantId = other.json().variants[0].id;

    await post('/api/inventory/receipts', {
      warehouseId,
      lines: [
        { variantId, qty: 50, unitCost: '6.0000' },
        { variantId: otherVariantId, qty: 50, unitCost: '6.0000' },
      ],
    });

    const commission = await makeFeeType('COMMISSION');
    await makeRule({
      feeTypeId: commission,
      scope: 'category',
      categoryId,
      basis: 'item_price',
      method: 'percentage',
      value: '10.0000',
    });

    const order = await post('/api/orders', {
      platformId: tiktokId,
      warehouseId,
      lines: [
        { variantId, qtyOrdered: 5, unitPrice: '20.0000' }, // in the category
        { variantId: otherVariantId, qtyOrdered: 5, unitPrice: '40.0000' }, // not
      ],
      confirm: true,
      placedAt: '2026-06-15T10:00:00Z',
    });

    await post(`/api/orders/${order.json().id}/fees`, {});
    const payout = await get(`/api/orders/${order.json().id}/payout`);

    expect(payout.json().fees[0].basisAmount).toBe('100.0000');
  });

  it('rules on another platform never apply', async () => {
    const commission = await makeFeeType('COMMISSION');
    await makeRule({ feeTypeId: commission, platformId: ebayId, value: '50.0000' });

    const order = await orderWorth100(tiktokId);
    await post(`/api/orders/${order.id}/fees`, {});

    expect((await get(`/api/orders/${order.id}/payout`)).json().fees).toHaveLength(0);
    expect((await get(`/api/orders/${order.id}/payout`)).json().estimatedSettlement).toBe(
      '100.0000',
    );
  });

  it('a rule that expired before the order date does not apply', async () => {
    const commission = await makeFeeType('COMMISSION');
    await makeRule({
      feeTypeId: commission,
      value: '8.0000',
      effectiveFrom: '2026-01-01',
      effectiveTo: '2026-03-01', // ended before the 15 June order
    });

    const order = await orderWorth100();
    await post(`/api/orders/${order.id}/fees`, {});

    expect((await get(`/api/orders/${order.id}/payout`)).json().fees).toHaveLength(0);
  });
});

describe('freezing and recomputation', () => {
  afterAll(closeApp);

  it('refuses to recompute silently once fees are frozen', async () => {
    const commission = await makeFeeType('COMMISSION');
    await makeRule({ feeTypeId: commission, value: '8.0000' });

    const order = await orderWorth100();
    await post(`/api/orders/${order.id}/fees`, {});

    const again = await post(`/api/orders/${order.id}/fees`, {});
    expect(again.statusCode).toBe(409);
    expect(again.json().error.message).toContain('already computed');
  });

  it('replaces frozen fees only when recompute is explicit, and audits it', async () => {
    const commission = await makeFeeType('COMMISSION');
    const rule = await makeRule({ feeTypeId: commission, value: '8.0000' });

    const order = await orderWorth100();
    await post(`/api/orders/${order.id}/fees`, {});
    await patch(`/api/fee-rules/${rule.id}`, { value: '5.0000' });

    const recomputed = await post(`/api/orders/${order.id}/fees`, { recompute: true });
    expect(recomputed.statusCode).toBe(201);
    expect(recomputed.json().fees[0].amount).toBe('5.0000');
    expect(recomputed.json().fees).toHaveLength(1); // replaced, not duplicated

    const audit = await get('/api/admin/audit-logs?entityType=order_fees');
    expect(audit.json().meta.total).toBe(2);
  });

  it('reports a payout with no fees when none have been computed', async () => {
    const order = await orderWorth100();
    const payout = await get(`/api/orders/${order.id}/payout`);

    expect(payout.json().feesComputed).toBe(false);
    expect(payout.json().fees).toHaveLength(0);
    expect(payout.json().estimatedSettlement).toBe('100.0000');
  });

  it('computes contribution from the snapshotted COGS once dispatched', async () => {
    const commission = await makeFeeType('COMMISSION');
    await makeRule({ feeTypeId: commission, value: '10.0000' });

    const order = await orderWorth100();
    await post(`/api/orders/${order.id}/shipments`, {
      lines: [{ orderLineId: order.lines[0].id, qty: 5 }],
    });
    await post(`/api/orders/${order.id}/fees`, {});

    const payout = await get(`/api/orders/${order.id}/payout`);
    expect(payout.json().totalCogs).toBe('30.0000'); // 5 * 6.00
    expect(payout.json().estimatedSettlement).toBe('90.0000');
    expect(payout.json().estimatedContribution).toBe('60.0000'); // 90 - 30
  });

  it('includes shipping and discounts in the settlement formula', async () => {
    const commission = await makeFeeType('COMMISSION');
    await makeRule({ feeTypeId: commission, value: '10.0000' });

    await post('/api/inventory/receipts', {
      warehouseId,
      lines: [{ variantId, qty: 50, unitCost: '6.0000' }],
    });
    const order = await post('/api/orders', {
      platformId: tiktokId,
      warehouseId,
      lines: [{ variantId, qtyOrdered: 5, unitPrice: '20.0000' }],
      discounts: '5.0000',
      shippingCharged: '4.0000',
      confirm: true,
      placedAt: '2026-06-15T10:00:00Z',
    });

    await post(`/api/orders/${order.json().id}/fees`, {});

    // 100 - 5 + 4 = 99, minus a 10% fee on gross (10.00) = 89.00
    const payout = await get(`/api/orders/${order.json().id}/payout`);
    expect(payout.json().totalFees).toBe('10.0000');
    expect(payout.json().estimatedSettlement).toBe('89.0000');
  });
});

describe('what-if pricing', () => {
  afterAll(closeApp);

  it('prices a hypothetical sale on every platform after fees', async () => {
    const commission = await makeFeeType('COMMISSION');
    await makeRule({ feeTypeId: commission, platformId: tiktokId, value: '8.0000' });
    await makeRule({ feeTypeId: commission, platformId: ebayId, value: '12.8000' });

    // Landed cost of 10.40 for the variant.
    const supplier = await post('/api/costing/suppliers', { code: 'ACME', name: 'Acme' });
    const packaging = await post('/api/costing/component-types', {
      code: 'PACKAGING',
      name: 'Packaging',
      allocation: 'per_unit',
    });
    await post('/api/costing/variant-costs', {
      variantId,
      supplierId: supplier.json().id,
      supplierUnitPrice: '10.0000',
      effectiveFrom: '2026-01-01',
      lines: [{ componentTypeId: packaging.json().id, value: '0.4000' }],
    });

    const res = await post('/api/what-if', {
      variantId,
      price: '20.0000',
      qty: 1,
      asOf: '2026-06-15',
    });

    expect(res.statusCode).toBe(200);
    const byCode = Object.fromEntries(
      res.json().rows.map((r: { platformCode: string }) => [r.platformCode, r]),
    );

    // TikTok: 20.00 - 8% (1.60) = 18.40 settlement, less 10.40 cost = 8.00
    expect(byCode.TIKTOK).toMatchObject({
      totalFees: '1.6000',
      estimatedSettlement: '18.4000',
      landedUnitCost: '10.4000',
      contribution: '8.0000',
      contributionPercent: '40.00',
    });

    // eBay charges more, so the same price nets less.
    expect(byCode.EBAY).toMatchObject({
      totalFees: '2.5600',
      estimatedSettlement: '17.4400',
      contribution: '7.0400',
    });

    // The channel that looks identical on price is not identical on profit.
    expect(byCode.TIKTOK.contribution).not.toBe(byCode.EBAY.contribution);
  });

  it('returns a null contribution when the variant has no cost build-up', async () => {
    const commission = await makeFeeType('COMMISSION');
    await makeRule({ feeTypeId: commission, value: '8.0000' });

    const res = await post('/api/what-if', { variantId, price: '20.0000', qty: 1 });

    const tiktok = res.json().rows.find((r: { platformCode: string }) => r.platformCode === 'TIKTOK');
    expect(tiktok.estimatedSettlement).toBe('18.4000');
    expect(tiktok.landedUnitCost).toBeNull();
    expect(tiktok.contribution).toBeNull();
  });

  it('scales fees and cost with the quantity', async () => {
    const commission = await makeFeeType('COMMISSION');
    await makeRule({ feeTypeId: commission, platformId: tiktokId, value: '10.0000' });

    const res = await post('/api/what-if', {
      variantId,
      price: '20.0000',
      qty: 3,
      platformIds: [tiktokId],
    });

    const row = res.json().rows[0];
    expect(row.gross).toBe('60.0000');
    expect(row.totalFees).toBe('6.0000');
    expect(row.estimatedSettlement).toBe('54.0000');
  });
});

describe('rule validation and permissions', () => {
  afterAll(closeApp);

  it('requires the scope column matching the scope', async () => {
    const commission = await makeFeeType('COMMISSION');

    const res = await post('/api/fee-rules', {
      feeTypeId: commission,
      scope: 'variant', // but no variantId
      platformId: tiktokId,
      basis: 'order_gross',
      method: 'percentage',
      value: '10.0000',
      effectiveFrom: '2026-01-01',
    });

    expect(res.statusCode).toBe(400);
    expect(res.json().error.message).toContain('scope column');
  });

  it('requires at least one tier on a tiered rule', async () => {
    const commission = await makeFeeType('COMMISSION');

    const res = await post('/api/fee-rules', {
      feeTypeId: commission,
      scope: 'platform',
      platformId: tiktokId,
      basis: 'order_gross',
      method: 'tiered',
      effectiveFrom: '2026-01-01',
      tiers: [],
    });

    expect(res.statusCode).toBe(400);
    expect(res.json().error.message).toContain('at least one tier');
  });

  it('applies a tiered rule against real order data', async () => {
    const commission = await makeFeeType('COMMISSION');
    await makeRule({
      feeTypeId: commission,
      method: 'tiered',
      tiers: [
        { minBasis: '0.0000', maxBasis: '50.0000', method: 'percentage', value: '10.0000' },
        { minBasis: '50.0000', maxBasis: null, method: 'percentage', value: '5.0000' },
      ],
    });

    const order = await orderWorth100(); // gross 100 -> upper band
    await post(`/api/orders/${order.id}/fees`, {});

    expect((await get(`/api/orders/${order.id}/payout`)).json().fees[0].amount).toBe('5.0000');
  });

  it('rejects a duplicate fee type code', async () => {
    await makeFeeType('COMMISSION');
    const res = await post('/api/fee-types', { code: 'COMMISSION', name: 'Duplicate' });
    expect(res.statusCode).toBe(409);
  });

  it('lets a finance user manage fee rules but blocks a warehouse user', async () => {
    const finance = await createUser([ROLES.FINANCE]);
    const warehouseUser = await createUser([ROLES.WAREHOUSE]);

    const created = await post(
      '/api/fee-types',
      { code: 'FINANCE_OK', name: 'Finance may write' },
      finance,
    );
    expect(created.statusCode).toBe(201);

    const blocked = await get('/api/fee-rules', warehouseUser);
    expect(blocked.statusCode).toBe(403);
    expect(blocked.json().error.details).toEqual({ required: 'fee:read' });
  });

  it('lists rules in force on a given date', async () => {
    const commission = await makeFeeType('COMMISSION');
    await makeRule({ feeTypeId: commission, effectiveFrom: '2026-01-01', effectiveTo: '2026-03-01' });
    await makeRule({ feeTypeId: commission, effectiveFrom: '2026-03-01' });

    const inMarch = await get('/api/fee-rules?asOf=2026-06-01');
    expect(inMarch.json().meta.total).toBe(1);

    const all = await get('/api/fee-rules');
    expect(all.json().meta.total).toBe(2);
  });
});

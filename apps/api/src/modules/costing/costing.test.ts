import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { ROLES } from '@inventory/shared';
import { closeApp, createUser, getApp, idemKey, type TestUser } from '../../../test/helpers';

let admin: TestUser;
let variantId: number;
let warehouseId: number;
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

/** Creates a component type and returns its id. */
async function makeComponentType(
  code: string,
  allocation: 'per_unit' | 'per_order' | 'percent_of_supplier',
  sortOrder = 0,
): Promise<number> {
  const res = await post('/api/costing/component-types', {
    code,
    name: code,
    allocation,
    sortOrder,
  });
  expect(res.statusCode, `create ${code}`).toBe(201);
  return res.json().id;
}

beforeEach(async () => {
  admin = await createUser([ROLES.ADMIN]);

  const warehouse = await post('/api/catalog/warehouses', { code: 'MAIN', name: 'Main' });
  warehouseId = warehouse.json().id;

  const product = await post('/api/catalog/products', {
    name: 'Merino Wool Socks',
    skuPrefix: 'SOCKS',
  });
  variantId = product.json().variants[0].id;

  const supplier = await post('/api/costing/suppliers', {
    code: 'ACME',
    name: 'Acme Mills',
    leadTimeDays: 21,
  });
  supplierId = supplier.json().id;
});

/**
 * Phase 3 acceptance: adding a brand new component type requires zero code
 * changes and immediately appears in landed cost.
 */
describe('ACCEPTANCE: a new component type appears in landed cost with no code changes', () => {
  afterAll(closeApp);

  it('creates a type via the API and sees it in the breakdown immediately', async () => {
    const packaging = await makeComponentType('PACKAGING', 'per_unit', 1);

    const cost = await post('/api/costing/variant-costs', {
      variantId,
      supplierId,
      supplierUnitPrice: '10.0000',
      defaultOrderQty: 100,
      effectiveFrom: '2026-01-01',
      lines: [{ componentTypeId: packaging, value: '0.4000' }],
    });
    expect(cost.statusCode).toBe(201);

    const before = await get(`/api/costing/variants/${variantId}/landed-cost?asOf=2026-06-01`);
    expect(before.json().landed.landedUnitCost).toBe('10.4000');

    // A component type nobody anticipated — invented at runtime, no deploy.
    const levy = await makeComponentType('CARBON_LEVY', 'per_order', 2);

    await patch(`/api/costing/variant-costs/${cost.json().id}`, {
      lines: [
        { componentTypeId: packaging, value: '0.4000' },
        { componentTypeId: levy, value: '250.0000' },
      ],
    });

    const after = await get(`/api/costing/variants/${variantId}/landed-cost?asOf=2026-06-01`);
    const breakdown = after.json().landed;

    expect(breakdown.components).toHaveLength(2);
    expect(breakdown.components.find((c: { code: string }) => c.code === 'CARBON_LEVY')).toMatchObject({
      allocation: 'per_order',
      perUnit: '2.5000', // 250 / 100
      total: '250.0000',
    });
    expect(breakdown.landedUnitCost).toBe('12.9000'); // 10 + 0.40 + 2.50
  });

  it('supports all three allocation strategies added at runtime', async () => {
    const perUnit = await makeComponentType('PACK', 'per_unit', 1);
    const perOrder = await makeComponentType('FREIGHT', 'per_order', 2);
    const percent = await makeComponentType('DUTY', 'percent_of_supplier', 3);

    await post('/api/costing/variant-costs', {
      variantId,
      supplierId,
      supplierUnitPrice: '12.5000',
      defaultOrderQty: 250,
      effectiveFrom: '2026-01-01',
      lines: [
        { componentTypeId: perUnit, value: '0.4000' },
        { componentTypeId: perOrder, value: '75.0000' },
        { componentTypeId: percent, value: '5.0000' },
      ],
    });

    const res = await get(`/api/costing/variants/${variantId}/landed-cost?asOf=2026-06-01`);
    const landed = res.json().landed;

    expect(landed.components.map((c: { code: string }) => c.code)).toEqual([
      'PACK',
      'FREIGHT',
      'DUTY',
    ]);
    expect(landed.landedUnitCost).toBe('13.8250');
    expect(landed.landedTotalCost).toBe('3456.2500');
  });

  it('recalculates the per-unit split when a different quantity is requested', async () => {
    const freight = await makeComponentType('FREIGHT', 'per_order');

    await post('/api/costing/variant-costs', {
      variantId,
      supplierId,
      supplierUnitPrice: '10.0000',
      defaultOrderQty: 100,
      effectiveFrom: '2026-01-01',
      lines: [{ componentTypeId: freight, value: '500.0000' }],
    });

    const at100 = await get(`/api/costing/variants/${variantId}/landed-cost?asOf=2026-06-01`);
    expect(at100.json().landed.landedUnitCost).toBe('15.0000'); // 500/100 = 5

    const at500 = await get(
      `/api/costing/variants/${variantId}/landed-cost?asOf=2026-06-01&quantity=500`,
    );
    expect(at500.json().landed.landedUnitCost).toBe('11.0000'); // 500/500 = 1
  });

  it('refuses to deactivate a component type that build-ups still reference', async () => {
    const packaging = await makeComponentType('PACKAGING', 'per_unit');

    await post('/api/costing/variant-costs', {
      variantId,
      supplierId,
      supplierUnitPrice: '10.0000',
      effectiveFrom: '2026-01-01',
      lines: [{ componentTypeId: packaging, value: '0.4000' }],
    });

    const res = await patch(`/api/costing/component-types/${packaging}`, { isActive: false });

    expect(res.statusCode).toBe(400);
    expect(res.json().error.message).toContain('used by existing cost build-ups');
  });

  it('rejects a duplicate component type code', async () => {
    await makeComponentType('PACKAGING', 'per_unit');
    const res = await post('/api/costing/component-types', {
      code: 'PACKAGING',
      name: 'Duplicate',
      allocation: 'per_unit',
    });
    expect(res.statusCode).toBe(409);
  });
});

/**
 * Phase 3 acceptance: landed cost and moving-average cost are clearly separate
 * concepts in both the API and the UI.
 */
describe('ACCEPTANCE: landed cost and moving-average cost stay separate', () => {
  afterAll(closeApp);

  it('returns them as distinct fields that never influence each other', async () => {
    const packaging = await makeComponentType('PACKAGING', 'per_unit');

    // Planning number: 10.00 supplier + 0.40 packaging = 10.40
    await post('/api/costing/variant-costs', {
      variantId,
      supplierId,
      supplierUnitPrice: '10.0000',
      defaultOrderQty: 100,
      effectiveFrom: '2026-01-01',
      lines: [{ componentTypeId: packaging, value: '0.4000' }],
    });

    // Reality: stock actually received at 4.00 and 6.00, so the average is 5.00.
    await post('/api/inventory/receipts', {
      warehouseId,
      lines: [{ variantId, qty: 10, unitCost: '4.0000' }],
    });
    await post('/api/inventory/receipts', {
      warehouseId,
      lines: [{ variantId, qty: 10, unitCost: '6.0000' }],
    });

    const res = await get(`/api/costing/variants/${variantId}/costing?asOf=2026-06-01`);
    const body = res.json();

    // Two clearly separate concepts, side by side.
    expect(body.landed.landedUnitCost).toBe('10.4000');
    expect(body.weightedAverageUnitCost).toBe('5.0000');
    expect(body.movingAverage).toEqual([
      {
        warehouseId,
        warehouseCode: 'MAIN',
        onHand: 20,
        avgUnitCost: '5.0000',
        stockValue: '100.0000',
      },
    ]);

    expect(body.comparison).toEqual({
      landedUnitCost: '10.4000',
      averageUnitCost: '5.0000',
      difference: '5.4000',
      differencePercent: '108.00',
    });
  });

  it('changing the landed cost build-up does not touch stock_items.avg_unit_cost', async () => {
    await post('/api/inventory/receipts', {
      warehouseId,
      lines: [{ variantId, qty: 10, unitCost: '4.0000' }],
    });

    const packaging = await makeComponentType('PACKAGING', 'per_unit');
    const cost = await post('/api/costing/variant-costs', {
      variantId,
      supplierId,
      supplierUnitPrice: '99.0000',
      effectiveFrom: '2026-01-01',
      lines: [{ componentTypeId: packaging, value: '50.0000' }],
    });

    await patch(`/api/costing/variant-costs/${cost.json().id}`, {
      supplierUnitPrice: '500.0000',
    });

    const stock = await get(`/api/inventory/stock?variantId=${variantId}`);
    expect(stock.json().data[0].avgUnitCost).toBe('4.0000'); // untouched
  });

  it('receiving stock does not change the landed cost build-up', async () => {
    const packaging = await makeComponentType('PACKAGING', 'per_unit');
    await post('/api/costing/variant-costs', {
      variantId,
      supplierId,
      supplierUnitPrice: '10.0000',
      effectiveFrom: '2026-01-01',
      lines: [{ componentTypeId: packaging, value: '0.4000' }],
    });

    await post('/api/inventory/receipts', {
      warehouseId,
      lines: [{ variantId, qty: 50, unitCost: '99.0000' }],
    });

    const res = await get(`/api/costing/variants/${variantId}/landed-cost?asOf=2026-06-01`);
    expect(res.json().landed.landedUnitCost).toBe('10.4000'); // untouched
  });

  it('reports moving average per warehouse, weighted by units held', async () => {
    const second = await post('/api/catalog/warehouses', { code: 'OVER', name: 'Overflow' });

    await post('/api/inventory/receipts', {
      warehouseId,
      lines: [{ variantId, qty: 90, unitCost: '10.0000' }],
    });
    await post('/api/inventory/receipts', {
      warehouseId: second.json().id,
      lines: [{ variantId, qty: 10, unitCost: '20.0000' }],
    });

    const res = await get(`/api/costing/variants/${variantId}/costing`);
    const body = res.json();

    expect(body.movingAverage).toHaveLength(2);
    // (90*10 + 10*20) / 100 = 11.00 — not the naive (10+20)/2 = 15.
    expect(body.weightedAverageUnitCost).toBe('11.0000');
  });

  it('returns a null landed cost and no comparison when no build-up covers the date', async () => {
    await post('/api/inventory/receipts', {
      warehouseId,
      lines: [{ variantId, qty: 5, unitCost: '3.0000' }],
    });

    const res = await get(`/api/costing/variants/${variantId}/costing`);

    expect(res.json().landed).toBeNull();
    expect(res.json().appliedCost).toBeNull();
    expect(res.json().comparison).toBeNull();
    // Reality is still reported even with no plan to compare against.
    expect(res.json().weightedAverageUnitCost).toBe('3.0000');
  });
});

describe('effective dating', () => {
  afterAll(closeApp);

  it('picks the build-up in force on the requested date', async () => {
    await post('/api/costing/variant-costs', {
      variantId,
      supplierId,
      supplierUnitPrice: '10.0000',
      effectiveFrom: '2026-01-01',
      effectiveTo: '2026-07-01',
    });
    await post('/api/costing/variant-costs', {
      variantId,
      supplierId,
      supplierUnitPrice: '12.0000',
      effectiveFrom: '2026-07-01',
    });

    const june = await get(
      `/api/costing/variants/${variantId}/landed-cost?asOf=2026-06-30&supplierId=${supplierId}`,
    );
    expect(june.json().landed.landedUnitCost).toBe('10.0000');

    // Half-open: the 1st belongs to the new range, not the old one.
    const july = await get(
      `/api/costing/variants/${variantId}/landed-cost?asOf=2026-07-01&supplierId=${supplierId}`,
    );
    expect(july.json().landed.landedUnitCost).toBe('12.0000');
  });

  it('returns nothing for a date before any build-up starts', async () => {
    await post('/api/costing/variant-costs', {
      variantId,
      supplierId,
      supplierUnitPrice: '10.0000',
      effectiveFrom: '2026-06-01',
    });

    const res = await get(
      `/api/costing/variants/${variantId}/landed-cost?asOf=2026-01-01&supplierId=${supplierId}`,
    );
    expect(res.json().landed).toBeNull();
  });

  it('rejects an overlapping date range for the same variant and supplier', async () => {
    await post('/api/costing/variant-costs', {
      variantId,
      supplierId,
      supplierUnitPrice: '10.0000',
      effectiveFrom: '2026-01-01',
      effectiveTo: '2026-07-01',
    });

    const res = await post('/api/costing/variant-costs', {
      variantId,
      supplierId,
      supplierUnitPrice: '11.0000',
      effectiveFrom: '2026-06-01',
      effectiveTo: '2026-08-01',
    });

    expect(res.statusCode).toBe(409);
    expect(res.json().error.message).toContain('already covers part of that date range');
  });

  it('allows the same range for a different supplier', async () => {
    const other = await post('/api/costing/suppliers', { code: 'OTHER', name: 'Other Mills' });

    await post('/api/costing/variant-costs', {
      variantId,
      supplierId,
      supplierUnitPrice: '10.0000',
      effectiveFrom: '2026-01-01',
    });

    const res = await post('/api/costing/variant-costs', {
      variantId,
      supplierId: other.json().id,
      supplierUnitPrice: '9.0000',
      effectiveFrom: '2026-01-01',
    });

    expect(res.statusCode).toBe(201);
  });

  it('prefers a supplier-specific build-up over the generic fallback', async () => {
    await post('/api/costing/variant-costs', {
      variantId,
      supplierId: null,
      supplierUnitPrice: '15.0000',
      effectiveFrom: '2026-01-01',
    });
    await post('/api/costing/variant-costs', {
      variantId,
      supplierId,
      supplierUnitPrice: '10.0000',
      effectiveFrom: '2026-01-01',
    });

    const specific = await get(
      `/api/costing/variants/${variantId}/landed-cost?asOf=2026-06-01&supplierId=${supplierId}`,
    );
    expect(specific.json().landed.landedUnitCost).toBe('10.0000');

    // With no supplier named, the generic build-up applies.
    const generic = await get(`/api/costing/variants/${variantId}/landed-cost?asOf=2026-06-01`);
    expect(generic.json().landed.landedUnitCost).toBe('15.0000');
  });

  it('rejects effectiveTo on or before effectiveFrom', async () => {
    const res = await post('/api/costing/variant-costs', {
      variantId,
      supplierId,
      supplierUnitPrice: '10.0000',
      effectiveFrom: '2026-07-01',
      effectiveTo: '2026-07-01',
    });

    expect(res.statusCode).toBe(400);
    expect(res.json().error.message).toContain('must be after');
  });

  it('lists cost history newest first', async () => {
    await post('/api/costing/variant-costs', {
      variantId,
      supplierId,
      supplierUnitPrice: '10.0000',
      effectiveFrom: '2026-01-01',
      effectiveTo: '2026-07-01',
    });
    await post('/api/costing/variant-costs', {
      variantId,
      supplierId,
      supplierUnitPrice: '12.0000',
      effectiveFrom: '2026-07-01',
    });

    const res = await get(`/api/costing/variants/${variantId}/cost-history`);

    expect(res.json().meta.total).toBe(2);
    expect(res.json().data.map((c: { supplierUnitPrice: string }) => c.supplierUnitPrice)).toEqual([
      '12.0000',
      '10.0000',
    ]);
    expect(res.json().data[0].supplierName).toBe('Acme Mills');
  });
});

describe('validation, preview and permissions', () => {
  afterAll(closeApp);

  it('rejects two lines using the same component type', async () => {
    const packaging = await makeComponentType('PACKAGING', 'per_unit');

    const res = await post('/api/costing/variant-costs', {
      variantId,
      supplierId,
      supplierUnitPrice: '10.0000',
      effectiveFrom: '2026-01-01',
      lines: [
        { componentTypeId: packaging, value: '0.4000' },
        { componentTypeId: packaging, value: '0.5000' },
      ],
    });

    expect(res.statusCode).toBe(400);
    expect(res.json().error.message).toContain('only once per build-up');
  });

  it('rejects a line referencing a component type that does not exist', async () => {
    const res = await post('/api/costing/variant-costs', {
      variantId,
      supplierId,
      supplierUnitPrice: '10.0000',
      effectiveFrom: '2026-01-01',
      lines: [{ componentTypeId: 9999, value: '1.0000' }],
    });

    expect(res.statusCode).toBe(404);
  });

  it('rejects a build-up against an archived supplier', async () => {
    await post(`/api/costing/suppliers/${supplierId}/archive`, {});

    const res = await post('/api/costing/variant-costs', {
      variantId,
      supplierId,
      supplierUnitPrice: '10.0000',
      effectiveFrom: '2026-01-01',
    });

    expect(res.statusCode).toBe(400);
    expect(res.json().error.message).toContain('archived supplier');
  });

  it('previews a landed cost without writing anything', async () => {
    const freight = await makeComponentType('FREIGHT', 'per_order');

    const res = await post('/api/costing/landed-cost/preview', {
      supplierUnitPrice: '20.0000',
      quantity: 40,
      lines: [{ componentTypeId: freight, value: '80.0000' }],
    });

    expect(res.statusCode).toBe(200);
    expect(res.json().landedUnitCost).toBe('22.0000');

    const history = await get(`/api/costing/variants/${variantId}/cost-history`);
    expect(history.json().meta.total).toBe(0);
  });

  it('lets a finance user manage costs but blocks a warehouse user', async () => {
    const finance = await createUser([ROLES.FINANCE]);
    const warehouseUser = await createUser([ROLES.WAREHOUSE]);

    const financeWrite = await post(
      '/api/costing/component-types',
      { code: 'FINANCE_OK', name: 'Finance may write', allocation: 'per_unit' },
      finance,
    );
    expect(financeWrite.statusCode).toBe(201);

    const warehouseRead = await get('/api/costing/component-types', warehouseUser);
    expect(warehouseRead.statusCode).toBe(403);
    expect(warehouseRead.json().error.details).toEqual({ required: 'cost:read' });
  });

  it('writes an audit row for every costing mutation', async () => {
    await makeComponentType('PACKAGING', 'per_unit');

    const res = await get('/api/admin/audit-logs?entityType=cost_component_type');
    expect(res.json().data).toHaveLength(1);
    expect(res.json().data[0].action).toBe('create');
    expect(res.json().data[0].userId).toBe(admin.id);
  });

  it('requires an Idempotency-Key on costing mutations', async () => {
    const app = await getApp();
    const res = await app.inject({
      method: 'POST',
      url: '/api/costing/component-types',
      headers: admin.auth,
      payload: { code: 'NOKEY', name: 'No key', allocation: 'per_unit' },
    });

    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe('IDEMPOTENCY_KEY_REQUIRED');
  });
});

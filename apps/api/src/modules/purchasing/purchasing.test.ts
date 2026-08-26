import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { ROLES } from '@inventory/shared';
import { db } from '../../db/client';
import { stockItems, stockLedger } from '../../db/schema/index';
import { closeApp, createUser, getApp, idemKey, type TestUser } from '../../../test/helpers';
import * as inventoryRepo from '../inventory/repo';

let admin: TestUser;
let supplierId: number;
let warehouseId: number;
let variantId: number;
let secondVariantId: number;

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

async function stockOf(variant = variantId, warehouse = warehouseId) {
  const rows = await db
    .select()
    .from(stockItems)
    .where(and(eq(stockItems.variantId, variant), eq(stockItems.warehouseId, warehouse)));
  return rows[0] ?? null;
}

/** Creates a draft PO for one variant. */
async function makePo(qty = 100, unitPrice = '4.0000') {
  const res = await post('/api/purchasing/purchase-orders', {
    supplierId,
    warehouseId,
    lines: [{ variantId, qtyOrdered: qty, unitPrice }],
  });
  expect(res.statusCode).toBe(201);
  return res.json();
}

beforeEach(async () => {
  admin = await createUser([ROLES.ADMIN]);

  const warehouse = await post('/api/catalog/warehouses', { code: 'MAIN', name: 'Main' });
  warehouseId = warehouse.json().id;

  const supplier = await post('/api/costing/suppliers', {
    code: 'ACME',
    name: 'Acme Mills',
    leadTimeDays: 21,
  });
  supplierId = supplier.json().id;

  const product = await post('/api/catalog/products', {
    name: 'Merino Wool Socks',
    skuPrefix: 'SOCKS',
    variants: [{ attributes: { Colour: 'Red' } }, { attributes: { Colour: 'Blue' } }],
  });
  variantId = product.json().variants[0].id;
  secondVariantId = product.json().variants[1].id;
});

/**
 * Phase 4 acceptance, verbatim:
 *   issue a PO for 100  -> in_transit 100
 *   receive 60          -> on_hand 60, in_transit 40, status partially_received
 *   receive the last 40 -> status received, in_transit 0
 */
describe('ACCEPTANCE: the purchase order lifecycle', () => {
  afterAll(closeApp);

  it('issue 100, receive 60, then receive the last 40', async () => {
    const po = await makePo(100, '4.0000');

    // --- draft: nothing has moved -------------------------------------------
    expect(po.status).toBe('draft');
    expect(await stockOf()).toBeNull();

    // --- issue: in_transit 100 ----------------------------------------------
    const issued = await post(`/api/purchasing/purchase-orders/${po.id}/issue`, {});
    expect(issued.statusCode).toBe(200);
    expect(issued.json().status).toBe('issued');

    let stock = await stockOf();
    expect(stock!.inTransit).toBe(100);
    expect(stock!.onHand).toBe(0);
    expect(stock!.reserved).toBe(0);

    const poLineId = po.lines[0].id;

    // --- receive 60: on_hand 60, in_transit 40, partially_received ----------
    const first = await post(`/api/purchasing/purchase-orders/${po.id}/receipts`, {
      lines: [{ poLineId, qty: 60 }],
    });
    expect(first.statusCode).toBe(201);

    stock = await stockOf();
    expect(stock!.onHand).toBe(60);
    expect(stock!.inTransit).toBe(40);
    expect(stock!.avgUnitCost).toBe('4.0000');

    let current = await get(`/api/purchasing/purchase-orders/${po.id}`);
    expect(current.json().status).toBe('partially_received');
    expect(current.json().lines[0]).toMatchObject({
      qtyOrdered: 100,
      qtyReceived: 60,
      qtyOutstanding: 40,
    });

    // --- receive the last 40: received, in_transit 0 ------------------------
    const second = await post(`/api/purchasing/purchase-orders/${po.id}/receipts`, {
      lines: [{ poLineId, qty: 40 }],
    });
    expect(second.statusCode).toBe(201);

    stock = await stockOf();
    expect(stock!.onHand).toBe(100);
    expect(stock!.inTransit).toBe(0);

    current = await get(`/api/purchasing/purchase-orders/${po.id}`);
    expect(current.json().status).toBe('received');
    expect(current.json().totalOutstanding).toBe(0);
    expect(current.json().closedAt).not.toBeNull();
  });

  it('records every movement in the ledger and reconciles', async () => {
    const po = await makePo(100, '4.0000');
    await post(`/api/purchasing/purchase-orders/${po.id}/issue`, {});
    await post(`/api/purchasing/purchase-orders/${po.id}/receipts`, {
      lines: [{ poLineId: po.lines[0].id, qty: 60 }],
    });

    const entries = await db
      .select()
      .from(stockLedger)
      .where(eq(stockLedger.variantId, variantId))
      .orderBy(stockLedger.id);

    expect(entries.map((e) => e.movementType)).toEqual(['in_transit_add', 'receipt']);

    // The issue leg only touches in_transit.
    expect(entries[0]).toMatchObject({
      qtyDelta: 0,
      inTransitDelta: 100,
      onHandAfter: 0,
      inTransitAfter: 100,
    });

    // The receipt leg moves in_transit into on_hand in ONE row, so the two can
    // never be observed out of step.
    expect(entries[1]).toMatchObject({
      qtyDelta: 60,
      inTransitDelta: -60,
      onHandAfter: 60,
      inTransitAfter: 40,
      unitCost: '4.0000',
      avgUnitCostAfter: '4.0000',
    });

    const sums = await inventoryRepo.sumLedger(variantId, warehouseId);
    const stock = await stockOf();
    expect(sums.qty).toBe(stock!.onHand);
    expect(sums.inTransit).toBe(stock!.inTransit);

    const reconcile = await get('/api/inventory/reconcile');
    expect(reconcile.json()).toEqual({ ok: true, drift: [] });
  });

  it('recalculates the moving average from the cost the goods actually arrived at', async () => {
    const po = await makePo(20, '4.0000');
    await post(`/api/purchasing/purchase-orders/${po.id}/issue`, {});

    // Ordered at 4.00, but the invoice came in at 6.00 for the second delivery.
    await post(`/api/purchasing/purchase-orders/${po.id}/receipts`, {
      lines: [{ poLineId: po.lines[0].id, qty: 10 }],
    });
    await post(`/api/purchasing/purchase-orders/${po.id}/receipts`, {
      lines: [{ poLineId: po.lines[0].id, qty: 10, unitCost: '6.0000' }],
    });

    const stock = await stockOf();
    expect(stock!.onHand).toBe(20);
    expect(stock!.avgUnitCost).toBe('5.0000'); // (10*4 + 10*6) / 20
  });

  it('handles a multi-line PO received across several deliveries', async () => {
    const po = await post('/api/purchasing/purchase-orders', {
      supplierId,
      warehouseId,
      lines: [
        { variantId, qtyOrdered: 50, unitPrice: '4.0000' },
        { variantId: secondVariantId, qtyOrdered: 30, unitPrice: '7.0000' },
      ],
    });
    const body = po.json();
    await post(`/api/purchasing/purchase-orders/${body.id}/issue`, {});

    expect((await stockOf(variantId))!.inTransit).toBe(50);
    expect((await stockOf(secondVariantId))!.inTransit).toBe(30);

    // Deliver all of line 1 but only part of line 2.
    await post(`/api/purchasing/purchase-orders/${body.id}/receipts`, {
      lines: [
        { poLineId: body.lines[0].id, qty: 50 },
        { poLineId: body.lines[1].id, qty: 10 },
      ],
    });

    let current = await get(`/api/purchasing/purchase-orders/${body.id}`);
    expect(current.json().status).toBe('partially_received');
    expect((await stockOf(variantId))!.inTransit).toBe(0);
    expect((await stockOf(secondVariantId))!.inTransit).toBe(20);

    await post(`/api/purchasing/purchase-orders/${body.id}/receipts`, {
      lines: [{ poLineId: body.lines[1].id, qty: 20 }],
    });

    current = await get(`/api/purchasing/purchase-orders/${body.id}`);
    expect(current.json().status).toBe('received');
    expect((await stockOf(secondVariantId))!.onHand).toBe(30);
    expect((await stockOf(secondVariantId))!.inTransit).toBe(0);
  });
});

describe('issuing and cancelling', () => {
  afterAll(closeApp);

  it('refuses to receive against a PO that has not been issued', async () => {
    const po = await makePo();

    const res = await post(`/api/purchasing/purchase-orders/${po.id}/receipts`, {
      lines: [{ poLineId: po.lines[0].id, qty: 10 }],
    });

    expect(res.statusCode).toBe(400);
    expect(res.json().error.message).toContain('Only an issued purchase order');
  });

  it('refuses to issue the same PO twice', async () => {
    const po = await makePo();
    await post(`/api/purchasing/purchase-orders/${po.id}/issue`, {});

    const again = await post(`/api/purchasing/purchase-orders/${po.id}/issue`, {});

    expect(again.statusCode).toBe(422);
    expect(again.json().error.code).toBe('INVALID_STATE_TRANSITION');
    expect((await stockOf())!.inTransit).toBe(100); // not doubled
  });

  it('releases outstanding in_transit when a PO is cancelled', async () => {
    const po = await makePo(100);
    await post(`/api/purchasing/purchase-orders/${po.id}/issue`, {});
    await post(`/api/purchasing/purchase-orders/${po.id}/receipts`, {
      lines: [{ poLineId: po.lines[0].id, qty: 60 }],
    });

    const cancelled = await post(`/api/purchasing/purchase-orders/${po.id}/cancel`, {
      reason: 'supplier discontinued the line',
    });

    expect(cancelled.statusCode).toBe(200);
    expect(cancelled.json().status).toBe('cancelled');

    const stock = await stockOf();
    // The 60 that physically arrived stay; the 40 still in transit are released.
    expect(stock!.onHand).toBe(60);
    expect(stock!.inTransit).toBe(0);

    const current = await get(`/api/purchasing/purchase-orders/${po.id}`);
    expect(current.json().lines[0]).toMatchObject({
      qtyReceived: 60,
      qtyCancelled: 40,
      qtyOutstanding: 0,
    });
  });

  it('cancels a draft without touching stock', async () => {
    const po = await makePo();

    const cancelled = await post(`/api/purchasing/purchase-orders/${po.id}/cancel`, {
      reason: 'ordered by mistake',
    });

    expect(cancelled.json().status).toBe('cancelled');
    expect(await stockOf()).toBeNull(); // never had a stock row
  });

  it('refuses to cancel an already-received PO', async () => {
    const po = await makePo(10);
    await post(`/api/purchasing/purchase-orders/${po.id}/issue`, {});
    await post(`/api/purchasing/purchase-orders/${po.id}/receipts`, {
      lines: [{ poLineId: po.lines[0].id, qty: 10 }],
    });

    const res = await post(`/api/purchasing/purchase-orders/${po.id}/cancel`, {
      reason: 'too late',
    });

    expect(res.statusCode).toBe(422);
  });

  it('requires a reason to cancel', async () => {
    const po = await makePo();
    const res = await post(`/api/purchasing/purchase-orders/${po.id}/cancel`, {});
    expect(res.statusCode).toBe(400);
  });
});

describe('receiving limits', () => {
  afterAll(closeApp);

  it('refuses to receive more than is outstanding', async () => {
    const po = await makePo(100);
    await post(`/api/purchasing/purchase-orders/${po.id}/issue`, {});

    const res = await post(`/api/purchasing/purchase-orders/${po.id}/receipts`, {
      lines: [{ poLineId: po.lines[0].id, qty: 101 }],
    });

    expect(res.statusCode).toBe(400);
    expect(res.json().error.message).toContain('only 100 is still outstanding');
    expect((await stockOf())!.inTransit).toBe(100); // nothing moved
  });

  it('counts earlier receipts when checking the outstanding quantity', async () => {
    const po = await makePo(100);
    await post(`/api/purchasing/purchase-orders/${po.id}/issue`, {});
    await post(`/api/purchasing/purchase-orders/${po.id}/receipts`, {
      lines: [{ poLineId: po.lines[0].id, qty: 60 }],
    });

    const res = await post(`/api/purchasing/purchase-orders/${po.id}/receipts`, {
      lines: [{ poLineId: po.lines[0].id, qty: 41 }],
    });

    expect(res.statusCode).toBe(400);
    expect(res.json().error.message).toContain('only 40 is still outstanding');
  });

  it('rejects a batch that over-receives one line across two entries', async () => {
    const po = await makePo(100);
    await post(`/api/purchasing/purchase-orders/${po.id}/issue`, {});

    // 60 + 60 in a single request exceeds the 100 outstanding.
    const res = await post(`/api/purchasing/purchase-orders/${po.id}/receipts`, {
      lines: [
        { poLineId: po.lines[0].id, qty: 60 },
        { poLineId: po.lines[0].id, qty: 60 },
      ],
    });

    expect(res.statusCode).toBe(400);
    expect((await stockOf())!.onHand).toBe(0);
  });

  it('rejects a line belonging to a different purchase order', async () => {
    const first = await makePo(10);
    const second = await makePo(10);
    await post(`/api/purchasing/purchase-orders/${second.id}/issue`, {});

    const res = await post(`/api/purchasing/purchase-orders/${second.id}/receipts`, {
      lines: [{ poLineId: first.lines[0].id, qty: 5 }],
    });

    expect(res.statusCode).toBe(400);
    expect(res.json().error.message).toContain('does not belong to this purchase order');
  });

  it('serialises two concurrent receipts against one PO', async () => {
    const po = await makePo(100);
    await post(`/api/purchasing/purchase-orders/${po.id}/issue`, {});
    const poLineId = po.lines[0].id;

    // Genuinely parallel. The PO header lock is what stops both reading the same
    // outstanding quantity and over-receiving.
    const results = await Promise.all([
      post(`/api/purchasing/purchase-orders/${po.id}/receipts`, {
        lines: [{ poLineId, qty: 60 }],
      }),
      post(`/api/purchasing/purchase-orders/${po.id}/receipts`, {
        lines: [{ poLineId, qty: 60 }],
      }),
    ]);

    const accepted = results.filter((r) => r.statusCode === 201);
    expect(accepted).toHaveLength(1);

    const stock = await stockOf();
    expect(stock!.onHand).toBe(60);
    expect(stock!.inTransit).toBe(40);
    expect(stock!.onHand + stock!.inTransit).toBe(100); // nothing invented or lost
  });
});

describe('supplier variants and pricing', () => {
  afterAll(closeApp);

  it('takes the agreed supplier price when a line omits one', async () => {
    await post('/api/purchasing/supplier-variants', {
      supplierId,
      variantId,
      unitPrice: '3.5000',
      supplierSku: 'ACME-SOCK-RED',
      moq: 10,
    });

    const po = await post('/api/purchasing/purchase-orders', {
      supplierId,
      warehouseId,
      lines: [{ variantId, qtyOrdered: 50 }],
    });

    expect(po.json().lines[0].unitPrice).toBe('3.5000');
    expect(po.json().orderTotal).toBe('175.0000');
  });

  it('rejects an order below the supplier minimum', async () => {
    await post('/api/purchasing/supplier-variants', {
      supplierId,
      variantId,
      unitPrice: '3.5000',
      moq: 25,
    });

    const res = await post('/api/purchasing/purchase-orders', {
      supplierId,
      warehouseId,
      lines: [{ variantId, qtyOrdered: 10 }],
    });

    expect(res.statusCode).toBe(400);
    expect(res.json().error.message).toContain('minimum order quantity of 25');
  });

  it('requires an explicit price when the supplier does not carry the variant', async () => {
    const res = await post('/api/purchasing/purchase-orders', {
      supplierId,
      warehouseId,
      lines: [{ variantId, qtyOrdered: 10 }],
    });

    expect(res.statusCode).toBe(400);
    expect(res.json().error.message).toContain('No agreed price');
  });

  it('keeps only one preferred supplier per variant', async () => {
    const other = await post('/api/costing/suppliers', { code: 'OTHER', name: 'Other Mills' });

    await post('/api/purchasing/supplier-variants', {
      supplierId,
      variantId,
      unitPrice: '3.5000',
      isPreferred: true,
    });
    await post('/api/purchasing/supplier-variants', {
      supplierId: other.json().id,
      variantId,
      unitPrice: '3.2000',
      isPreferred: true,
    });

    const res = await get(`/api/purchasing/supplier-variants?variantId=${variantId}`);
    const preferred = res.json().filter((sv: { isPreferred: boolean }) => sv.isPreferred);

    expect(preferred).toHaveLength(1);
    expect(preferred[0].supplierName).toBe('Other Mills');
  });

  it('rejects the same supplier carrying a variant twice', async () => {
    await post('/api/purchasing/supplier-variants', {
      supplierId,
      variantId,
      unitPrice: '3.5000',
    });

    const res = await post('/api/purchasing/supplier-variants', {
      supplierId,
      variantId,
      unitPrice: '4.0000',
    });

    expect(res.statusCode).toBe(409);
  });
});

describe('purchase order editing and validation', () => {
  afterAll(closeApp);

  it('allocates sequential PO numbers', async () => {
    const first = await makePo();
    const second = await makePo();

    const year = new Date().getUTCFullYear();
    expect(first.poNumber).toBe(`PO-${year}-0001`);
    expect(second.poNumber).toBe(`PO-${year}-0002`);
  });

  it('allows editing a draft but not an issued order', async () => {
    const po = await makePo(100);

    const edited = await patch(`/api/purchasing/purchase-orders/${po.id}`, {
      lines: [{ variantId, qtyOrdered: 250, unitPrice: '3.0000' }],
    });
    expect(edited.statusCode).toBe(200);
    expect(edited.json().lines[0].qtyOrdered).toBe(250);
    expect(edited.json().orderTotal).toBe('750.0000');

    await post(`/api/purchasing/purchase-orders/${po.id}/issue`, {});

    const blocked = await patch(`/api/purchasing/purchase-orders/${po.id}`, {
      lines: [{ variantId, qtyOrdered: 999, unitPrice: '3.0000' }],
    });
    expect(blocked.statusCode).toBe(400);
    expect(blocked.json().error.message).toContain('Only a draft');
    expect((await stockOf())!.inTransit).toBe(250); // unchanged
  });

  it('rejects a duplicate variant on one order', async () => {
    const res = await post('/api/purchasing/purchase-orders', {
      supplierId,
      warehouseId,
      lines: [
        { variantId, qtyOrdered: 10, unitPrice: '1.0000' },
        { variantId, qtyOrdered: 20, unitPrice: '1.0000' },
      ],
    });

    expect(res.statusCode).toBe(400);
    expect(res.json().error.message).toContain('only once on a purchase order');
  });

  it('rejects an archived supplier, warehouse or variant', async () => {
    await post(`/api/costing/suppliers/${supplierId}/archive`, {});

    const res = await post('/api/purchasing/purchase-orders', {
      supplierId,
      warehouseId,
      lines: [{ variantId, qtyOrdered: 10, unitPrice: '1.0000' }],
    });

    expect(res.statusCode).toBe(400);
    expect(res.json().error.message).toContain('archived supplier');
  });

  it('filters the PO list by status and supplier', async () => {
    const draft = await makePo();
    const issued = await makePo();
    await post(`/api/purchasing/purchase-orders/${issued.id}/issue`, {});

    const drafts = await get('/api/purchasing/purchase-orders?status=draft');
    expect(drafts.json().meta.total).toBe(1);
    expect(drafts.json().data[0].id).toBe(draft.id);

    const bySupplier = await get(`/api/purchasing/purchase-orders?supplierId=${supplierId}`);
    expect(bySupplier.json().meta.total).toBe(2);
  });

  it('links the goods receipt to the ledger rows it produced', async () => {
    const po = await makePo(10);
    await post(`/api/purchasing/purchase-orders/${po.id}/issue`, {});

    const receipt = await post(`/api/purchasing/purchase-orders/${po.id}/receipts`, {
      lines: [{ poLineId: po.lines[0].id, qty: 10 }],
      supplierReference: 'DN-88213',
    });

    const body = receipt.json();
    expect(body.receiptNumber).toMatch(/^GR-\d{4}-0001$/);
    expect(body.receiptTotal).toBe('40.0000');
    expect(body.receivedByName).toBe('Test User');

    const ledger = await get(`/api/inventory/ledger?correlationId=${body.correlationId}`);
    expect(ledger.json().meta.total).toBe(1);
    expect(ledger.json().data[0].movementType).toBe('receipt');
  });
});

describe('permissions and idempotency', () => {
  afterAll(closeApp);

  it('lets a warehouse user receive goods but not raise a purchase order', async () => {
    const warehouseUser = await createUser([ROLES.WAREHOUSE]);
    const po = await makePo(10);
    await post(`/api/purchasing/purchase-orders/${po.id}/issue`, {});

    const raise = await post(
      '/api/purchasing/purchase-orders',
      { supplierId, warehouseId, lines: [{ variantId, qtyOrdered: 5, unitPrice: '1.0000' }] },
      warehouseUser,
    );
    expect(raise.statusCode).toBe(403);
    expect(raise.json().error.details).toEqual({ required: 'purchasing:write' });

    const receive = await post(
      `/api/purchasing/purchase-orders/${po.id}/receipts`,
      { lines: [{ poLineId: po.lines[0].id, qty: 10 }] },
      warehouseUser,
    );
    expect(receive.statusCode).toBe(201);
  });

  it('replays a goods receipt rather than receiving twice', async () => {
    const app = await getApp();
    const po = await makePo(100);
    await post(`/api/purchasing/purchase-orders/${po.id}/issue`, {});

    const key = idemKey();
    const payload = { lines: [{ poLineId: po.lines[0].id, qty: 60 }] };
    const url = `/api/purchasing/purchase-orders/${po.id}/receipts`;

    const first = await app.inject({
      method: 'POST',
      url,
      headers: { ...admin.auth, 'idempotency-key': key },
      payload,
    });
    const second = await app.inject({
      method: 'POST',
      url,
      headers: { ...admin.auth, 'idempotency-key': key },
      payload,
    });

    expect(first.statusCode).toBe(201);
    expect(second.headers['idempotent-replay']).toBe('true');

    const stock = await stockOf();
    expect(stock!.onHand).toBe(60); // not 120
    expect(stock!.inTransit).toBe(40);
  });

  it('writes audit rows for issuing and receiving', async () => {
    const po = await makePo(10);
    await post(`/api/purchasing/purchase-orders/${po.id}/issue`, {});
    await post(`/api/purchasing/purchase-orders/${po.id}/receipts`, {
      lines: [{ poLineId: po.lines[0].id, qty: 10 }],
    });

    const poAudit = await get('/api/admin/audit-logs?entityType=purchase_order');
    expect(poAudit.json().meta.total).toBe(2); // create + issue
    expect(poAudit.json().data.every((r: { userId: number }) => r.userId === admin.id)).toBe(true);

    const receiptAudit = await get('/api/admin/audit-logs?entityType=goods_receipt');
    expect(receiptAudit.json().meta.total).toBe(1);
  });
});

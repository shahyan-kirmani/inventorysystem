import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { ROLES } from '@inventory/shared';
import { closeApp, createUser, getApp, idemKey, type TestUser } from '../../../test/helpers';
import { parseAmount, parseCsv, parseDate } from './mappers';

let admin: TestUser;
let tiktokId: number;
let warehouseId: number;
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

/**
 * A dispatched TikTok order worth 100.00 gross with a 10% fee, so the estimated
 * settlement is exactly 90.00 and COGS is 30.00.
 */
async function settledOrder(externalOrderId: string) {
  await post('/api/inventory/receipts', {
    warehouseId,
    lines: [{ variantId, qty: 50, unitCost: '6.0000' }],
  });

  const order = await post('/api/orders', {
    platformId: tiktokId,
    warehouseId,
    externalOrderId,
    lines: [{ variantId, qtyOrdered: 5, unitPrice: '20.0000' }],
    confirm: true,
    placedAt: '2026-06-15T10:00:00Z',
  });
  const body = order.json();

  await post(`/api/orders/${body.id}/shipments`, {
    lines: [{ orderLineId: body.lines[0].id, qty: 5 }],
  });
  await post(`/api/orders/${body.id}/fees`, {});

  return body;
}

function tiktokCsv(rows: string[]): string {
  return [
    'Order ID,Total revenue,Total fees,Total settlement amount,Currency,Order settled time',
    ...rows,
  ].join('\n');
}

beforeEach(async () => {
  admin = await createUser([ROLES.ADMIN]);

  const warehouse = await post('/api/catalog/warehouses', { code: 'MAIN', name: 'Main' });
  warehouseId = warehouse.json().id;

  const tiktok = await post('/api/sales/platforms', { code: 'TIKTOK', name: 'TikTok Shop' });
  tiktokId = tiktok.json().id;

  const product = await post('/api/catalog/products', {
    name: 'Merino Wool Socks',
    skuPrefix: 'SOCKS',
  });
  variantId = product.json().variants[0].id;

  // A 10% commission so estimated settlement is predictable.
  const feeType = await post('/api/fee-types', { code: 'COMMISSION', name: 'Commission' });
  await post('/api/fee-rules', {
    feeTypeId: feeType.json().id,
    scope: 'platform',
    platformId: tiktokId,
    basis: 'order_gross',
    method: 'percentage',
    value: '10.0000',
    effectiveFrom: '2026-01-01',
  });
});

/**
 * Phase 9 acceptance criteria, verbatim.
 */
describe('ACCEPTANCE 9: settlement reconciliation', () => {
  afterAll(closeApp);

  it('importing a statement auto-matches on external_order_id and flags variances', async () => {
    const onTarget = await settledOrder('TT-1001');
    const offTarget = await settledOrder('TT-1002');

    const res = await post('/api/settlements/import', {
      platformId: tiktokId,
      reference: 'JUN-2026-W1',
      csv: tiktokCsv([
        'TT-1001,100.00,10.00,90.00,GBP,2026-06-20',
        'TT-1002,100.00,25.00,75.00,GBP,2026-06-20', // 15.00 short
        'TT-9999,50.00,5.00,45.00,GBP,2026-06-20', // no such order
      ]),
    });

    expect(res.statusCode).toBe(201);
    const result = res.json();

    expect(result.mapper).toBe('TIKTOK');
    expect(result.rowsImported).toBe(3);
    expect(result.autoMatched).toBe(2);
    expect(result.unmatched).toBe(1);

    // The order that paid what was expected is not flagged.
    expect(result.flaggedVariances).toHaveLength(1);
    expect(result.flaggedVariances[0]).toMatchObject({
      orderNumber: offTarget.orderNumber,
      estimatedSettlement: '90.0000',
      actualSettlement: '75.0000',
      variance: '-15.0000',
    });

    const reconciled = await get('/api/reconciliation');
    const byOrder = Object.fromEntries(
      reconciled.json().data.map((r: { orderNumber: string }) => [r.orderNumber, r]),
    );

    expect(byOrder[onTarget.orderNumber]).toMatchObject({
      estimatedSettlement: '90.0000',
      actualSettlement: '90.0000',
      variance: '0.0000',
      withinTolerance: true,
    });
    expect(byOrder[offTarget.orderNumber].withinTolerance).toBe(false);
  });

  it('contribution reconciles: sum(actual) - sum(cogs)', async () => {
    await settledOrder('TT-1001');
    await settledOrder('TT-1002');

    await post('/api/settlements/import', {
      platformId: tiktokId,
      reference: 'JUN-2026-W1',
      csv: tiktokCsv([
        'TT-1001,100.00,10.00,90.00,GBP,2026-06-20',
        'TT-1002,100.00,10.00,88.00,GBP,2026-06-20',
      ]),
    });

    const report = await get('/api/reports/contribution');
    const body = report.json();

    expect(body.orderCount).toBe(2);
    expect(body.totalActual).toBe('178.0000'); // 90 + 88
    expect(body.totalCogs).toBe('60.0000'); // 2 orders * 5 units * 6.00
    expect(body.totalContribution).toBe('118.0000'); // 178 - 60
    expect(body.totalEstimated).toBe('180.0000');
    expect(body.totalVariance).toBe('-2.0000');

    expect(body.byPlatform).toHaveLength(1);
    expect(body.byPlatform[0]).toMatchObject({
      platformCode: 'TIKTOK',
      orderCount: 2,
      totalActual: '178.0000',
      totalContribution: '118.0000',
    });
  });

  it('an unmatched settlement line is visible and manually assignable', async () => {
    const order = await settledOrder('TT-1001');

    await post('/api/settlements/import', {
      platformId: tiktokId,
      reference: 'JUN-2026-W1',
      // The reference in the file does not match the order's external id.
      csv: tiktokCsv(['TT-MISTYPED,100.00,10.00,90.00,GBP,2026-06-20']),
    });

    // It sits in the unmatched queue rather than being forced onto an order.
    const queue = await get('/api/settlement-lines?matchStatus=unmatched');
    expect(queue.json().meta.total).toBe(1);
    const line = queue.json().data[0];
    expect(line.externalOrderId).toBe('TT-MISTYPED');
    expect(line.orderId).toBeNull();

    const matched = await post(`/api/settlement-lines/${line.id}/match`, {
      orderId: order.id,
      note: 'reference mistyped by the platform',
    });

    expect(matched.statusCode).toBe(200);
    expect(matched.json().matchStatus).toBe('manual');
    expect(matched.json().orderNumber).toBe(order.orderNumber);

    // Reconciliation updates immediately.
    const reconciled = await get(`/api/reconciliation`);
    expect(reconciled.json().data[0]).toMatchObject({
      actualSettlement: '90.0000',
      variance: '0.0000',
      withinTolerance: true,
    });

    expect((await get('/api/settlement-lines?matchStatus=unmatched')).json().meta.total).toBe(0);
  });
});

describe('several lines per order and late refunds', () => {
  afterAll(closeApp);

  it('accumulates several settlement lines onto one order across statements', async () => {
    const order = await settledOrder('TT-1001');

    // The platform pays in two instalments across two statements.
    await post('/api/settlements/import', {
      platformId: tiktokId,
      reference: 'WEEK-1',
      csv: tiktokCsv(['TT-1001,60.00,6.00,54.00,GBP,2026-06-20']),
    });
    await post('/api/settlements/import', {
      platformId: tiktokId,
      reference: 'WEEK-2',
      csv: tiktokCsv(['TT-1001,40.00,4.00,36.00,GBP,2026-06-27']),
    });

    const reconciled = await get('/api/reconciliation');
    expect(reconciled.json().data[0]).toMatchObject({
      actualSettlement: '90.0000', // 54 + 36
      lineCount: 2,
      variance: '0.0000',
      withinTolerance: true,
    });
  });

  it('handles a refund settling weeks after the sale', async () => {
    const order = await settledOrder('TT-1001');

    await post('/api/settlements/import', {
      platformId: tiktokId,
      reference: 'WEEK-1',
      csv: tiktokCsv(['TT-1001,100.00,10.00,90.00,GBP,2026-06-20']),
    });

    let reconciled = await get('/api/reconciliation');
    expect(reconciled.json().data[0].actualSettlement).toBe('90.0000');

    // Three weeks later a refund lands as a negative line.
    await post('/api/settlements/import', {
      platformId: tiktokId,
      reference: 'WEEK-4',
      csv: tiktokCsv(['TT-1001,-20.00,-2.00,-18.00,GBP,2026-07-11']),
    });

    reconciled = await get('/api/reconciliation');
    expect(reconciled.json().data[0]).toMatchObject({
      actualSettlement: '72.0000', // 90 - 18
      lineCount: 2,
      variance: '-18.0000',
      withinTolerance: false, // correctly flagged for review
    });
    void order;
  });

  it('leaves an ambiguous external id unmatched rather than guessing', async () => {
    // Two orders on different platforms could share an id, but within one
    // platform the unique index prevents it — so simulate the ambiguity via a
    // line whose id matches nothing.
    await settledOrder('TT-1001');

    await post('/api/settlements/import', {
      platformId: tiktokId,
      reference: 'WEEK-1',
      csv: tiktokCsv([',100.00,10.00,90.00,GBP,2026-06-20']),
    });

    const queue = await get('/api/settlement-lines?matchStatus=unmatched');
    expect(queue.json().meta.total).toBe(1);
    expect(queue.json().data[0].externalOrderId).toBeNull();
  });

  it('unmatching a line restores the order to unreconciled', async () => {
    const order = await settledOrder('TT-1001');
    await post('/api/settlements/import', {
      platformId: tiktokId,
      reference: 'WEEK-1',
      csv: tiktokCsv(['TT-1001,100.00,10.00,90.00,GBP,2026-06-20']),
    });

    const line = (await get(`/api/settlement-lines?orderId=${order.id}`)).json().data[0];
    const unmatched = await post(`/api/settlement-lines/${line.id}/unmatch`, {
      note: 'matched to the wrong order',
    });

    expect(unmatched.json().matchStatus).toBe('unmatched');
    expect(unmatched.json().orderId).toBeNull();

    const reconciled = await get('/api/reconciliation');
    expect(reconciled.json().data[0]).toMatchObject({
      actualSettlement: '0.0000',
      variance: '-90.0000',
      lineCount: 0,
    });
  });

  it('ignores a platform-level adjustment with no order', async () => {
    await settledOrder('TT-1001');
    await post('/api/settlements/import', {
      platformId: tiktokId,
      reference: 'WEEK-1',
      csv: tiktokCsv(['TT-ADJUST,0.00,0.00,-5.00,GBP,2026-06-20']),
    });

    const line = (await get('/api/settlement-lines?matchStatus=unmatched')).json().data[0];
    const ignored = await post(`/api/settlement-lines/${line.id}/ignore`, {
      note: 'monthly platform subscription, not order related',
    });

    expect(ignored.json().matchStatus).toBe('ignored');
    expect((await get('/api/settlement-lines?matchStatus=unmatched')).json().meta.total).toBe(0);
  });

  it('rejects a duplicate statement reference on one platform', async () => {
    await post('/api/settlements/import', {
      platformId: tiktokId,
      reference: 'WEEK-1',
      csv: tiktokCsv(['TT-1001,100.00,10.00,90.00,GBP,2026-06-20']),
    });

    const again = await post('/api/settlements/import', {
      platformId: tiktokId,
      reference: 'WEEK-1',
      csv: tiktokCsv(['TT-1002,100.00,10.00,90.00,GBP,2026-06-20']),
    });

    expect(again.statusCode).toBe(409);
  });
});

describe('the CSV mapper layer', () => {
  afterAll(closeApp);

  it('detects the mapper from the file headers', async () => {
    await settledOrder('TT-1001');

    const res = await post('/api/settlements/import', {
      platformId: tiktokId,
      reference: 'AUTO-DETECT',
      csv: tiktokCsv(['TT-1001,100.00,10.00,90.00,GBP,2026-06-20']),
    });

    expect(res.json().mapper).toBe('TIKTOK');
  });

  it('imports the generic format too', async () => {
    await settledOrder('TT-1001');

    const res = await post('/api/settlements/import', {
      platformId: tiktokId,
      reference: 'GENERIC-1',
      mapper: 'GENERIC',
      csv: [
        'external_order_id,line_type,gross_amount,fee_amount,net_amount,currency,posted_at',
        'TT-1001,sale,100.00,10.00,90.00,GBP,2026-06-20',
      ].join('\n'),
    });

    expect(res.json().mapper).toBe('GENERIC');
    expect(res.json().autoMatched).toBe(1);
  });

  it('refuses a file whose headers match no mapper', async () => {
    const res = await post('/api/settlements/import', {
      platformId: tiktokId,
      reference: 'BAD',
      csv: 'foo,bar\n1,2',
    });

    expect(res.statusCode).toBe(400);
    expect(res.json().error.message).toContain('No mapper matches');
  });

  it('reports missing columns when a mapper is named explicitly', async () => {
    const res = await post('/api/settlements/import', {
      platformId: tiktokId,
      reference: 'BAD',
      mapper: 'TIKTOK',
      csv: 'foo,bar\n1,2',
    });

    expect(res.statusCode).toBe(400);
    expect(res.json().error.message).toContain('missing required columns');
    expect(res.json().error.details.missing).toEqual(['Order ID']);
  });

  it('writes nothing on a dry run', async () => {
    await settledOrder('TT-1001');

    const res = await post('/api/settlements/import', {
      platformId: tiktokId,
      reference: 'DRY',
      csv: tiktokCsv(['TT-1001,100.00,10.00,90.00,GBP,2026-06-20']),
      dryRun: true,
    });

    expect(res.statusCode).toBe(200);
    expect(res.json().dryRun).toBe(true);
    expect(res.json().rowsImported).toBe(1);
    expect(res.json().settlement).toBeNull();
    expect((await get('/api/settlements')).json().meta.total).toBe(0);
  });

  it('records the stated total against what was actually imported', async () => {
    await settledOrder('TT-1001');

    const res = await post('/api/settlements/import', {
      platformId: tiktokId,
      reference: 'WEEK-1',
      statedTotal: '95.0000',
      csv: tiktokCsv(['TT-1001,100.00,10.00,90.00,GBP,2026-06-20']),
    });

    expect(res.json().settlement).toMatchObject({
      statedTotal: '95.0000',
      importedTotal: '90.0000',
      totalVariance: '5.0000', // the file does not add up to what it claims
    });
  });
});

/** The parser is where a silent mis-import would come from, so test it directly. */
describe('CSV parsing and amount handling', () => {
  it('handles quoted fields with embedded commas and quotes', () => {
    const { headers, rows } = parseCsv(
      'a,b,c\n1,"hello, world","say ""hi"""\n2,plain,value',
    );

    expect(headers).toEqual(['a', 'b', 'c']);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toEqual({ a: '1', b: 'hello, world', c: 'say "hi"' });
  });

  it('handles CRLF line endings and a trailing newline', () => {
    const { rows } = parseCsv('a,b\r\n1,2\r\n3,4\r\n');
    expect(rows).toEqual([
      { a: '1', b: '2' },
      { a: '3', b: '4' },
    ]);
  });

  it('strips a UTF-8 byte order mark', () => {
    const { headers } = parseCsv('﻿Order ID,Amount\n1,2');
    expect(headers[0]).toBe('Order ID');
  });

  it('parses the money formats marketplaces actually export', () => {
    expect(parseAmount('1,234.56')).toBe('1234.5600');
    expect(parseAmount('£12.34')).toBe('12.3400');
    expect(parseAmount('(12.34)')).toBe('-12.3400'); // accounting negative
    expect(parseAmount('-5.00')).toBe('-5.0000');
    expect(parseAmount('12.34 GBP')).toBe('12.3400');
    expect(parseAmount('')).toBe('0.0000');
    expect(parseAmount(undefined)).toBe('0.0000');
    // An unparseable value becomes zero, never NaN — NaN would poison the totals.
    expect(parseAmount('n/a')).toBe('0.0000');
  });

  it('parses the date formats marketplaces actually export', () => {
    expect(parseDate('2026-06-20')).toBe('2026-06-20');
    expect(parseDate('2026-06-20T14:33:00Z')).toBe('2026-06-20');
    expect(parseDate('20/06/2026')).toBe('2026-06-20'); // day first
    expect(parseDate('06/20/2026', false)).toBe('2026-06-20'); // month first
    expect(parseDate('')).toBeNull();
    expect(parseDate(undefined)).toBeNull();
  });
});

describe('permissions', () => {
  afterAll(closeApp);

  it('lets a finance user import but blocks a warehouse user from reading', async () => {
    const finance = await createUser([ROLES.FINANCE]);
    const warehouseUser = await createUser([ROLES.WAREHOUSE]);

    await settledOrder('TT-1001');

    const imported = await post(
      '/api/settlements/import',
      {
        platformId: tiktokId,
        reference: 'FIN-1',
        csv: tiktokCsv(['TT-1001,100.00,10.00,90.00,GBP,2026-06-20']),
      },
      finance,
    );
    expect(imported.statusCode).toBe(201);

    const blocked = await get('/api/settlement-lines', warehouseUser);
    expect(blocked.statusCode).toBe(403);
    expect(blocked.json().error.details).toEqual({ required: 'settlement:read' });
  });

  it('audits an import and every manual match', async () => {
    const order = await settledOrder('TT-1001');
    await post('/api/settlements/import', {
      platformId: tiktokId,
      reference: 'WEEK-1',
      csv: tiktokCsv(['TT-OTHER,100.00,10.00,90.00,GBP,2026-06-20']),
    });

    const line = (await get('/api/settlement-lines?matchStatus=unmatched')).json().data[0];
    await post(`/api/settlement-lines/${line.id}/match`, { orderId: order.id });

    expect((await get('/api/admin/audit-logs?entityType=settlement')).json().meta.total).toBe(1);
    expect(
      (await get('/api/admin/audit-logs?entityType=settlement_line')).json().meta.total,
    ).toBe(1);
  });
});

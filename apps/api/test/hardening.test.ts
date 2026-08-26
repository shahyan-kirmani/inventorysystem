import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import pino from 'pino';
import { ROLES } from '@inventory/shared';
import { db } from '../src/db/client';
import { stockItems } from '../src/db/schema/index';
import { enqueue } from '../src/jobs/queue';
import { jobRegistry } from '../src/jobs/definitions/index';
import { JobRunner } from '../src/jobs/runner';
import { closeApp, createUser, getApp, idemKey, type TestUser } from './helpers';

let admin: TestUser;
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

function runner() {
  return new JobRunner(pino({ level: 'silent' }), 60_000, 10);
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
});

/**
 * Phase 11 acceptance: deliberately corrupting a stock_items row causes the
 * reconciliation job to alert on the next run.
 */
describe('ACCEPTANCE 11: the nightly reconciliation job catches drift', () => {
  afterAll(closeApp);

  it('alerts when a stock_items row is corrupted behind the ledger', async () => {
    await post('/api/inventory/receipts', {
      warehouseId,
      lines: [{ variantId, qty: 100, unitCost: '5.0000' }],
    });

    // A clean run raises nothing.
    await enqueue('reconcile_ledger');
    expect(await runner().tick()).toBe(1);
    expect((await get('/api/notifications')).json().meta.total).toBe(0);
    expect((await get('/api/inventory/reconcile')).json().ok).toBe(true);

    // Corrupt the row directly, exactly as a stray UPDATE would.
    await db
      .update(stockItems)
      .set({ onHand: 4242 })
      .where(
        and(eq(stockItems.variantId, variantId), eq(stockItems.warehouseId, warehouseId)),
      );

    await enqueue('reconcile_ledger', {}, { dedupeKey: 'after-corruption' });
    expect(await runner().tick()).toBe(1);

    const notifications = await get('/api/notifications');
    expect(notifications.json().meta.total).toBe(1);

    const alert = notifications.json().data[0];
    expect(alert.type).toBe('ledger_drift');
    expect(alert.severity).toBe('critical');
    expect(alert.title).toContain(`variant ${variantId}`);
    expect(alert.body).toContain('4242');
    expect(alert.body).toContain('100'); // what the ledger actually sums to
    expect(alert.body).toContain('outside applyMovements');

    // And the dashboard surfaces it too.
    const dashboard = await get('/api/dashboard');
    expect(dashboard.json().ledgerDrift).toBe(1);
  });

  it('does not repeat the alert while it is still unread', async () => {
    await post('/api/inventory/receipts', {
      warehouseId,
      lines: [{ variantId, qty: 100, unitCost: '5.0000' }],
    });

    await db
      .update(stockItems)
      .set({ onHand: 999 })
      .where(
        and(eq(stockItems.variantId, variantId), eq(stockItems.warehouseId, warehouseId)),
      );

    await enqueue('reconcile_ledger', {}, { dedupeKey: 'run-1' });
    await runner().tick();
    await enqueue('reconcile_ledger', {}, { dedupeKey: 'run-2' });
    await runner().tick();

    expect((await get('/api/notifications')).json().meta.total).toBe(1);
  });

  it('never repairs the drift automatically', async () => {
    await post('/api/inventory/receipts', {
      warehouseId,
      lines: [{ variantId, qty: 100, unitCost: '5.0000' }],
    });

    await db
      .update(stockItems)
      .set({ onHand: 7 })
      .where(
        and(eq(stockItems.variantId, variantId), eq(stockItems.warehouseId, warehouseId)),
      );

    await enqueue('reconcile_ledger');
    await runner().tick();

    // A silent correction would destroy the evidence of how it happened.
    const rows = await db
      .select()
      .from(stockItems)
      .where(
        and(eq(stockItems.variantId, variantId), eq(stockItems.warehouseId, warehouseId)),
      );
    expect(rows[0]!.onHand).toBe(7);
    expect((await get('/api/inventory/reconcile')).json().ok).toBe(false);
  });

  it('stays quiet across a full order lifecycle', async () => {
    const platform = await post('/api/sales/platforms', { code: 'TIKTOK', name: 'TikTok' });

    await post('/api/inventory/receipts', {
      warehouseId,
      lines: [{ variantId, qty: 50, unitCost: '5.0000' }],
    });

    const order = await post('/api/orders', {
      platformId: platform.json().id,
      warehouseId,
      lines: [{ variantId, qtyOrdered: 10, unitPrice: '20.0000' }],
      confirm: true,
    });
    await post(`/api/orders/${order.json().id}/shipments`, {
      lines: [{ orderLineId: order.json().lines[0].id, qty: 6 }],
    });
    await post(`/api/orders/${order.json().id}/returns`, {
      reason: 'one back',
      lines: [{ orderLineId: order.json().lines[0].id, qty: 1, condition: 'sellable' }],
    });

    await enqueue('reconcile_ledger');
    await runner().tick();

    expect((await get('/api/notifications')).json().meta.total).toBe(0);
    expect((await get('/api/inventory/reconcile')).json().ok).toBe(true);
  });
});

describe('job registration', () => {
  afterAll(closeApp);

  it('registers every hardening job with the runner', () => {
    expect(jobRegistry.has('reconcile_ledger')).toBe(true);
    expect(jobRegistry.has('low_stock_check')).toBe(true);
    expect(jobRegistry.has('purge_idempotency_keys')).toBe(true);
  });

  it('retries nothing on the reconciliation job — a rerun is the retry', async () => {
    expect(jobRegistry.get('reconcile_ledger')!.maxAttempts).toBe(1);
  });

  it('purges expired idempotency keys', async () => {
    await enqueue('purge_idempotency_keys');
    expect(await runner().tick()).toBe(1);

    const jobs = await get('/api/admin/jobs?type=purge_idempotency_keys');
    expect(jobs.json().data[0].status).toBe('done');
  });
});

describe('rate limiting', () => {
  afterAll(closeApp);

  it('is registered and exposes its headers', async () => {
    const res = await get('/api/catalog/warehouses');

    expect(res.statusCode).toBe(200);
    // The plugin is active even though the test allowance is effectively
    // unlimited — a missing header would mean it never registered.
    expect(res.headers['x-ratelimit-limit']).toBeDefined();
    expect(res.headers['x-ratelimit-remaining']).toBeDefined();
  });
});

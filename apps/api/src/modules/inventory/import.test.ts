import { randomUUID } from 'node:crypto';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { and, eq, inArray } from 'drizzle-orm';
import { PERMISSIONS, ROLES, type StockImportResult } from '@inventory/shared';
import { db } from '../../db/client';
import {
  auditLogs,
  permissions,
  productVariants,
  rolePermissions,
  roles,
  stockItems,
  stockLedger,
  userRoles,
  users,
} from '../../db/schema/index';
import { hashPassword } from '../../lib/password';
import {
  TEST_PASSWORD,
  closeApp,
  createUser,
  getApp,
  idemKey,
  login,
  type TestUser,
} from '../../../test/helpers';

let admin: TestUser;
let mainId: number;
let overflowId: number;
let redSku: string;
let blueSku: string;
let redVariantId: number;

beforeEach(async () => {
  admin = await createUser([ROLES.ADMIN]);
  const app = await getApp();

  const makeWarehouse = async (code: string, name: string) => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/catalog/warehouses',
      headers: { ...admin.auth, 'idempotency-key': idemKey() },
      payload: { code, name },
    });
    return res.json().id as number;
  };

  mainId = await makeWarehouse('MAIN', 'Main');
  overflowId = await makeWarehouse('OVER', 'Overflow');

  const product = await app.inject({
    method: 'POST',
    url: '/api/catalog/products',
    headers: { ...admin.auth, 'idempotency-key': idemKey() },
    payload: {
      name: 'Merino Wool Socks',
      skuPrefix: 'SOCKS',
      variants: [{ attributes: { Colour: 'Red' } }, { attributes: { Colour: 'Blue' } }],
    },
  });

  const variants = product.json().variants as { id: number; sku: string }[];
  redVariantId = variants[0]!.id;
  redSku = variants[0]!.sku;
  blueSku = variants[1]!.sku;
});

afterAll(async () => {
  await closeApp();
});

async function importCsv(
  payload: Record<string, unknown>,
  user: TestUser = admin,
) {
  const app = await getApp();
  return app.inject({
    method: 'POST',
    url: '/api/inventory/stock/import',
    headers: { ...user.auth, 'idempotency-key': idemKey() },
    payload: { reason: 'bulk import test', ...payload },
  });
}

async function importOk(payload: Record<string, unknown>): Promise<StockImportResult> {
  const res = await importCsv(payload);
  expect(res.statusCode, res.body).toBe(200);
  return res.json() as StockImportResult;
}

async function stockRow(sku: string, warehouseId: number) {
  const [variant] = await db
    .select({ id: productVariants.id })
    .from(productVariants)
    .where(eq(productVariants.sku, sku.toUpperCase()));

  const rows = await db
    .select()
    .from(stockItems)
    .where(and(eq(stockItems.variantId, variant!.id), eq(stockItems.warehouseId, warehouseId)));
  return rows[0] ?? null;
}

/**
 * A user holding exactly these permissions, through a role created on the spot.
 * The seeded roles are deliberately coarse, so a test needing a narrow slice of
 * access has to build it.
 */
async function createUserWithPermissions(codes: readonly string[]): Promise<TestUser> {
  const suffix = randomUUID().slice(0, 8);
  const [role] = await db.insert(roles).values({ code: `test-${suffix}`, name: `Test ${suffix}` });

  const permissionRows = await db
    .select()
    .from(permissions)
    .where(inArray(permissions.code, [...codes]));

  await db
    .insert(rolePermissions)
    .values(permissionRows.map((row) => ({ roleId: role.insertId, permissionId: row.id })));

  const email = `${suffix}@test.local`;
  const [user] = await db.insert(users).values({
    email,
    name: 'Narrow User',
    passwordHash: await hashPassword(TEST_PASSWORD),
  });
  await db.insert(userRoles).values({ userId: user.insertId, roleId: role.insertId });

  return login(email, user.insertId);
}

describe('stock CSV import', () => {
  /* -------------------------------------------------------- receive mode */

  it('receives stock and moves the weighted average cost', async () => {
    const first = await importOk({
      mode: 'receive',
      csv: `sku,warehouse,qty,unit_cost\n${redSku},MAIN,10,5.0000`,
    });
    expect(first.committed).toBe(true);
    expect(first.movementsApplied).toBe(1);

    let row = await stockRow(redSku, mainId);
    expect(row).toMatchObject({ onHand: 10, reserved: 0 });
    expect(row!.avgUnitCost).toBe('5.0000');

    // new_avg = (10 * 5 + 10 * 7) / 20 = 6
    await importOk({
      mode: 'receive',
      csv: `sku,warehouse,qty,unit_cost\n${redSku},MAIN,10,7.0000`,
    });

    row = await stockRow(redSku, mainId);
    expect(row).toMatchObject({ onHand: 20 });
    expect(row!.avgUnitCost).toBe('6.0000');
  });

  it('requires a unit cost when receiving', async () => {
    const result = await importOk({
      mode: 'receive',
      csv: `sku,warehouse,qty\n${redSku},MAIN,10`,
    });
    expect(result.committed).toBe(false);
    expect(result.errors[0]).toMatchObject({ rowNumber: 2, column: 'unit_cost' });
  });

  it('requires stock:receive on top of stock:adjust for receive mode', async () => {
    // No seeded role holds stock:adjust without stock:receive, so the case is
    // built explicitly — it is the whole point of the in-handler check.
    const adjuster = await createUserWithPermissions([
      PERMISSIONS.STOCK_READ,
      PERMISSIONS.STOCK_ADJUST,
    ]);

    const adjusting = await importCsv(
      { mode: 'adjust', csv: `sku,warehouse,qty\n${redSku},MAIN,1` },
      adjuster,
    );
    expect(adjusting.statusCode, adjusting.body).toBe(200);

    const receiving = await importCsv(
      { mode: 'receive', csv: `sku,warehouse,qty,unit_cost\n${redSku},MAIN,1,1.0000` },
      adjuster,
    );
    expect(receiving.statusCode).toBe(403);
  });

  it('refuses a user with no stock permissions at all', async () => {
    const res = await importCsv(
      { mode: 'adjust', csv: `sku,warehouse,qty\n${redSku},MAIN,1` },
      await createUser([ROLES.FINANCE]),
    );
    expect(res.statusCode).toBe(403);
  });

  /* --------------------------------------------------------- adjust mode */

  it('applies signed deltas and leaves the average cost alone', async () => {
    await importOk({ mode: 'receive', csv: `sku,warehouse,qty,unit_cost\n${redSku},MAIN,10,5.0000` });

    await importOk({ mode: 'adjust', csv: `sku,warehouse,qty\n${redSku},MAIN,-3` });

    const row = await stockRow(redSku, mainId);
    expect(row).toMatchObject({ onHand: 7 });
    // An adjustment carries no cost of its own, so the average must not move.
    expect(row!.avgUnitCost).toBe('5.0000');
  });

  it('rejects an adjustment of zero', async () => {
    const result = await importOk({ mode: 'adjust', csv: `sku,warehouse,qty\n${redSku},MAIN,0` });
    expect(result.committed).toBe(false);
    expect(result.errors[0]).toMatchObject({ column: 'qty' });
  });

  /* ------------------------------------------------------------ set mode */

  it('computes the delta from current on-hand', async () => {
    await importOk({ mode: 'receive', csv: `sku,warehouse,qty,unit_cost\n${redSku},MAIN,10,5.0000` });

    const result = await importOk({ mode: 'set', csv: `sku,warehouse,qty\n${redSku},MAIN,4` });

    expect(result.rows[0]).toMatchObject({ onHandBefore: 10, qtyDelta: -6, onHandAfter: 4 });
    expect((await stockRow(redSku, mainId))!.onHand).toBe(4);
  });

  it('skips a row that is already at the target rather than writing a no-op', async () => {
    await importOk({ mode: 'receive', csv: `sku,warehouse,qty,unit_cost\n${redSku},MAIN,10,5.0000` });

    const result = await importOk({ mode: 'set', csv: `sku,warehouse,qty\n${redSku},MAIN,10` });

    expect(result.committed).toBe(true);
    expect(result.movementsApplied).toBe(0);
    expect(result.skipped[0]).toMatchObject({ rowNumber: 2 });
    expect(result.correlationId).toBeNull();
  });

  it('refuses a target below zero', async () => {
    const result = await importOk({ mode: 'set', csv: `sku,warehouse,qty\n${redSku},MAIN,-1` });
    expect(result.committed).toBe(false);
    expect(result.errors[0]).toMatchObject({ column: 'qty' });
  });

  /* --------------------------------------------------- ledger and audit */

  it('writes one ledger row per movement, all under one correlation id', async () => {
    const result = await importOk({
      mode: 'receive',
      csv: [
        'sku,warehouse,qty,unit_cost',
        `${redSku},MAIN,10,5.0000`,
        `${blueSku},MAIN,4,6.0000`,
        `${redSku},OVER,2,5.0000`,
      ].join('\n'),
    });

    expect(result.movementsApplied).toBe(3);

    const entries = await db
      .select()
      .from(stockLedger)
      .where(eq(stockLedger.correlationId, result.correlationId!));

    expect(entries).toHaveLength(3);
    expect(entries.every((e) => e.movementType === 'receipt')).toBe(true);
    expect(entries.every((e) => e.reason === 'bulk import test')).toBe(true);
    expect(entries.every((e) => e.refType === 'stock_import_receive')).toBe(true);
    expect(entries.every((e) => e.userId === admin.id)).toBe(true);
  });

  it('records on_hand_after on every ledger row', async () => {
    const result = await importOk({
      mode: 'receive',
      csv: `sku,warehouse,qty,unit_cost\n${redSku},MAIN,10,5.0000`,
    });

    const entries = await db
      .select()
      .from(stockLedger)
      .where(eq(stockLedger.correlationId, result.correlationId!));

    expect(entries[0]).toMatchObject({ qtyDelta: 10, onHandAfter: 10, reservedAfter: 0 });
  });

  it('writes an audit row for a real import and none for a dry run', async () => {
    const csv = `sku,warehouse,qty,unit_cost\n${redSku},MAIN,10,5.0000`;

    await importOk({ mode: 'receive', csv, dryRun: true });
    expect(
      await db.select().from(auditLogs).where(eq(auditLogs.entityType, 'stock_import')),
    ).toEqual([]);

    await importOk({ mode: 'receive', csv });
    const rows = await db
      .select()
      .from(auditLogs)
      .where(eq(auditLogs.entityType, 'stock_import'));
    expect(rows).toHaveLength(1);
  });

  /* --------------------------------------------------------- invariants */

  it('refuses the whole file when one row would drive on-hand negative', async () => {
    await importOk({ mode: 'receive', csv: `sku,warehouse,qty,unit_cost\n${redSku},MAIN,5,5.0000` });

    const res = await importCsv({
      mode: 'adjust',
      csv: ['sku,warehouse,qty', `${blueSku},MAIN,3`, `${redSku},MAIN,-99`].join('\n'),
    });

    expect(res.statusCode).toBe(422);

    // Neither row landed: the good one must not have survived the bad one.
    expect((await stockRow(redSku, mainId))!.onHand).toBe(5);
    const blue = await db.select().from(stockItems).where(eq(stockItems.warehouseId, mainId));
    expect(blue.find((r) => r.variantId !== redVariantId)?.onHand ?? 0).toBe(0);
  });

  it('never leaves reserved above on_hand', async () => {
    const app = await getApp();
    await importOk({ mode: 'receive', csv: `sku,warehouse,qty,unit_cost\n${redSku},MAIN,10,5.0000` });

    await app.inject({
      method: 'POST',
      url: '/api/inventory/reservations',
      headers: { ...admin.auth, 'idempotency-key': idemKey() },
      payload: {
        variantId: redVariantId,
        warehouseId: mainId,
        qty: 8,
        refType: 'test',
        refId: 'r-1',
      },
    });

    // Setting on-hand to 5 would leave reserved (8) above on_hand.
    const res = await importCsv({ mode: 'set', csv: `sku,warehouse,qty\n${redSku},MAIN,5` });
    expect(res.statusCode).toBe(422);

    const row = await stockRow(redSku, mainId);
    expect(row!.onHand).toBe(10);
    expect(row!.reserved).toBeLessThanOrEqual(row!.onHand);
  });

  /* -------------------------------------------------------------- dryRun */

  it('previews without writing, then applies the same numbers for real', async () => {
    const csv = [
      'sku,warehouse,qty,unit_cost',
      `${redSku},MAIN,10,5.0000`,
      `${blueSku},MAIN,4,6.0000`,
    ].join('\n');

    const dry = await importOk({ mode: 'receive', csv, dryRun: true });
    expect(dry.committed).toBe(false);
    expect(dry.correlationId).toBeNull();
    expect(dry.movementsApplied).toBe(2);
    expect(dry.rows.map((r) => r.qtyDelta)).toEqual([10, 4]);
    expect(await db.select().from(stockLedger)).toEqual([]);

    const real = await importOk({ mode: 'receive', csv });
    expect(real.committed).toBe(true);
    expect(real.rows.map((r) => r.qtyDelta)).toEqual(dry.rows.map((r) => r.qtyDelta));
  });

  /* ------------------------------------------------------------ the edges */

  it('resolves the warehouse from defaultWarehouseId when the column is blank', async () => {
    const result = await importOk({
      mode: 'receive',
      defaultWarehouseId: overflowId,
      csv: `sku,qty,unit_cost\n${redSku},6,5.0000`,
    });

    expect(result.rows[0]).toMatchObject({ warehouseCode: 'OVER' });
    expect((await stockRow(redSku, overflowId))!.onHand).toBe(6);
  });

  it('errors when a row has no warehouse and there is no default', async () => {
    const result = await importOk({
      mode: 'receive',
      csv: `sku,qty,unit_cost\n${redSku},6,5.0000`,
    });
    expect(result.committed).toBe(false);
    expect(result.errors[0]).toMatchObject({ column: 'warehouse' });
  });

  it('rejects an unknown SKU and an unknown warehouse by row', async () => {
    const result = await importOk({
      mode: 'receive',
      csv: [
        'sku,warehouse,qty,unit_cost',
        'NOT-A-SKU,MAIN,1,1.0000',
        `${redSku},NOWHERE,1,1.0000`,
      ].join('\n'),
    });

    expect(result.committed).toBe(false);
    expect(result.errors).toEqual([
      expect.objectContaining({ rowNumber: 2, column: 'sku' }),
      expect.objectContaining({ rowNumber: 3, column: 'warehouse' }),
    ]);
  });

  it('reports field, lookup and duplicate problems from one upload', async () => {
    // The three kinds are found in different passes. Reporting only the first
    // kind would send the operator round the fix-and-re-upload loop the
    // all-or-nothing design exists to avoid.
    const result = await importOk({
      mode: 'receive',
      csv: [
        'sku,warehouse,qty,unit_cost',
        `${redSku},MAIN,10,5.0000`,
        'NOT-A-SKU,MAIN,5,5.0000',
        `${blueSku},ATLANTIS,5,5.0000`,
        `${redSku},MAIN,notanumber,5.0000`,
        `${redSku},MAIN,7,5.0000`,
      ].join('\n'),
    });

    expect(result.committed).toBe(false);
    expect(result.errors).toEqual([
      expect.objectContaining({ rowNumber: 3, column: 'sku' }),
      expect.objectContaining({ rowNumber: 4, column: 'warehouse' }),
      expect.objectContaining({ rowNumber: 5, column: 'qty' }),
      expect.objectContaining({ rowNumber: 6, column: 'sku' }),
    ]);

    // And the two valid rows did not land.
    expect(await db.select().from(stockLedger)).toEqual([]);
  });

  it('rejects the same SKU and warehouse appearing twice', async () => {
    const result = await importOk({
      mode: 'receive',
      csv: [
        'sku,warehouse,qty,unit_cost',
        `${redSku},MAIN,5,5.0000`,
        `${redSku},MAIN,3,5.0000`,
      ].join('\n'),
    });

    expect(result.committed).toBe(false);
    expect(result.errors[0]!.message).toMatch(/also appears on line 2/);
  });

  it('accepts the same SKU in two different warehouses', async () => {
    const result = await importOk({
      mode: 'receive',
      csv: [
        'sku,warehouse,qty,unit_cost',
        `${redSku},MAIN,5,5.0000`,
        `${redSku},OVER,3,5.0000`,
      ].join('\n'),
    });
    expect(result.committed).toBe(true);
    expect(result.movementsApplied).toBe(2);
  });

  it('reads a lowercase SKU and warehouse code', async () => {
    const result = await importOk({
      mode: 'receive',
      csv: `sku,warehouse,qty,unit_cost\n${redSku.toLowerCase()},main,5,5.0000`,
    });
    expect(result.committed).toBe(true);
    expect((await stockRow(redSku, mainId))!.onHand).toBe(5);
  });

  it('strips a currency symbol from unit_cost', async () => {
    const result = await importOk({
      mode: 'receive',
      csv: `sku,warehouse,qty,unit_cost\n${redSku},MAIN,4,£5.50`,
    });
    expect(result.rows[0]!.unitCost).toBe('5.5000');
  });

  it('rejects a negative unit cost', async () => {
    const result = await importOk({
      mode: 'receive',
      csv: `sku,warehouse,qty,unit_cost\n${redSku},MAIN,4,-5.00`,
    });
    expect(result.committed).toBe(false);
    expect(result.errors[0]).toMatchObject({ column: 'unit_cost' });
  });

  it('rejects a file with no qty column', async () => {
    const res = await importCsv({ mode: 'adjust', csv: 'sku,warehouse\nA-1,MAIN' });
    expect(res.statusCode).toBe(400);
  });

  it('requires a reason', async () => {
    const app = await getApp();
    const res = await app.inject({
      method: 'POST',
      url: '/api/inventory/stock/import',
      headers: { ...admin.auth, 'idempotency-key': idemKey() },
      payload: { mode: 'adjust', csv: `sku,warehouse,qty\n${redSku},MAIN,1` },
    });
    expect(res.statusCode).toBe(400);
  });

  it('replays rather than re-applying when the idempotency key repeats', async () => {
    const app = await getApp();
    const key = idemKey();
    const payload = {
      mode: 'receive',
      reason: 'bulk import test',
      csv: `sku,warehouse,qty,unit_cost\n${redSku},MAIN,10,5.0000`,
    };

    const first = await app.inject({
      method: 'POST',
      url: '/api/inventory/stock/import',
      headers: { ...admin.auth, 'idempotency-key': key },
      payload,
    });
    const second = await app.inject({
      method: 'POST',
      url: '/api/inventory/stock/import',
      headers: { ...admin.auth, 'idempotency-key': key },
      payload,
    });

    expect(second.json()).toEqual(first.json());
    expect((await stockRow(redSku, mainId))!.onHand).toBe(10);
  });

  it('applies two concurrent imports to the same SKU without losing either', async () => {
    const csv = (qty: number) => `sku,warehouse,qty,unit_cost\n${redSku},MAIN,${qty},5.0000`;
    const app = await getApp();

    const send = (qty: number) =>
      app.inject({
        method: 'POST',
        url: '/api/inventory/stock/import',
        headers: { ...admin.auth, 'idempotency-key': idemKey() },
        payload: { mode: 'receive', reason: 'concurrent test', csv: csv(qty) },
      });

    const [a, b] = await Promise.all([send(10), send(7)]);

    expect(a.statusCode).toBe(200);
    expect(b.statusCode).toBe(200);
    expect((await stockRow(redSku, mainId))!.onHand).toBe(17);
  });
});

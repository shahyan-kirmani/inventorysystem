import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { ROLES, type ProductImportResult } from '@inventory/shared';
import { db } from '../../db/client';
import { auditLogs, productVariants, products } from '../../db/schema/index';
import { closeApp, createUser, getApp, idemKey, type TestUser } from '../../../test/helpers';

let admin: TestUser;

beforeEach(async () => {
  admin = await createUser([ROLES.ADMIN]);
});

afterAll(async () => {
  await closeApp();
});

async function importCsv(
  csv: string,
  options: Record<string, unknown> = {},
  user: TestUser = admin,
) {
  const app = await getApp();
  return app.inject({
    method: 'POST',
    url: '/api/catalog/products/import',
    headers: { ...user.auth, 'idempotency-key': idemKey() },
    payload: { csv, ...options },
  });
}

async function importOk(csv: string, options: Record<string, unknown> = {}) {
  const res = await importCsv(csv, options);
  expect(res.statusCode, res.body).toBe(200);
  return res.json() as ProductImportResult;
}

const HEADER = 'product_name,sku,variant_name,category,brand,barcode,gtin,attributes,weight_grams,sku_prefix,description';

describe('product CSV import', () => {
  it('creates one product from several variant rows', async () => {
    const result = await importOk(
      [
        HEADER,
        'Merino Socks,,Red,,Northern Mills,,,Colour=Red,80,SOCKS,Warm socks',
        'Merino Socks,,Blue,,Northern Mills,,,Colour=Blue,80,SOCKS,',
      ].join('\n'),
    );

    expect(result.committed).toBe(true);
    expect(result.errors).toEqual([]);
    expect(result.productsCreated).toBe(1);
    expect(result.variantsCreated).toBe(2);

    const rows = await db.select().from(products);
    expect(rows).toHaveLength(1);

    const variants = await db
      .select()
      .from(productVariants)
      .where(eq(productVariants.productId, rows[0]!.id));
    expect(variants).toHaveLength(2);
    expect(variants.map((v) => v.attributes)).toEqual(
      expect.arrayContaining([{ Colour: 'Red' }, { Colour: 'Blue' }]),
    );
  });

  it('generates a SKU when the column is blank and honours one when given', async () => {
    const result = await importOk(
      [HEADER, 'Cotton Tee,TEE-CUSTOM-1,Small,,,,,Size=S,,TEE,'].join('\n'),
    );
    expect(result.variantsCreated).toBe(1);

    const variants = await db.select().from(productVariants);
    expect(variants[0]!.sku).toBe('TEE-CUSTOM-1');

    const generated = await importOk([HEADER, 'Wool Hat,,One size,,,,,,,HAT,'].join('\n'));
    expect(generated.variantsCreated).toBe(1);

    const all = await db.select().from(productVariants);
    const hat = all.find((v) => v.sku !== 'TEE-CUSTOM-1');
    expect(hat!.sku).toMatch(/^HAT/);
  });

  it('adds rows to a product that already exists rather than duplicating it', async () => {
    await importOk([HEADER, 'Merino Socks,,Red,,,,,Colour=Red,,SOCKS,'].join('\n'));
    const second = await importOk([HEADER, 'merino socks,,Green,,,,,Colour=Green,,,'].join('\n'));

    expect(second.productsCreated).toBe(0);
    expect(second.variantsCreated).toBe(1);
    expect(await db.select().from(products)).toHaveLength(1);
  });

  /* ------------------------------------------------------- all or nothing */

  it('writes nothing at all when any row is invalid', async () => {
    const result = await importOk(
      [
        HEADER,
        'Good Product,,Red,,,,,Colour=Red,,GOODP,',
        'Bad Product,,Blue,,,,123,Colour=Blue,,BADP,',
      ].join('\n'),
    );

    expect(result.committed).toBe(false);
    expect(result.errors).toEqual([
      expect.objectContaining({ rowNumber: 3, column: 'gtin' }),
    ]);
    // The valid row on line 2 must not have survived.
    expect(await db.select().from(products)).toEqual([]);
  });

  it('reports every bad row in one response rather than stopping at the first', async () => {
    const result = await importOk(
      [
        HEADER,
        ',,Red,,,,,,,,',
        'Weighty,,Blue,,,,,,not-a-number,,',
        'Attrs,,Green,,,,,Colour,,,',
      ].join('\n'),
    );

    expect(result.errors.map((e) => e.column)).toEqual([
      'product_name',
      'weight_grams',
      'attributes',
    ]);
    expect(result.errors.map((e) => e.rowNumber)).toEqual([2, 3, 4]);
  });

  it('rejects a file whose category does not exist unless asked to create it', async () => {
    const strict = await importOk([HEADER, 'Boots,,Brown,Footwear,,,,,,BOOTS,'].join('\n'));
    expect(strict.committed).toBe(false);
    expect(strict.errors[0]).toMatchObject({ column: 'category' });

    const lenient = await importOk([HEADER, 'Boots,,Brown,Footwear,,,,,,BOOTS,'].join('\n'), {
      createMissingCategories: true,
    });
    expect(lenient.committed).toBe(true);
    expect(lenient.categoriesCreated).toBe(1);
  });

  it('files every row of one file under a category it created once', async () => {
    const result = await importOk(
      [
        HEADER,
        'Boots,,Brown,Footwear,,,,,,BOOTS,',
        'Sandals,,Tan,Footwear,,,,,,SAND,',
      ].join('\n'),
      { createMissingCategories: true },
    );
    expect(result.categoriesCreated).toBe(1);
    expect(result.productsCreated).toBe(2);
  });

  /* -------------------------------------------------------- existing SKUs */

  it('skips an existing SKU by default and updates it on request', async () => {
    await importOk([HEADER, 'Tee,TEE-1,Small,,,,,Size=S,100,TEE,'].join('\n'));

    const skipped = await importOk(
      [HEADER, 'Tee,TEE-1,Renamed,,,5012345678900,,Size=S,200,TEE,'].join('\n'),
    );
    expect(skipped.variantsCreated).toBe(0);
    expect(skipped.variantsUpdated).toBe(0);
    expect(skipped.skipped[0]).toMatchObject({ rowNumber: 2, column: 'sku' });

    const updated = await importOk(
      [HEADER, 'Tee,TEE-1,Renamed,,,5012345678900,,Size=S,200,TEE,'].join('\n'),
      { onExisting: 'update' },
    );
    expect(updated.variantsUpdated).toBe(1);

    const variant = await db
      .select()
      .from(productVariants)
      .where(eq(productVariants.sku, 'TEE-1'));
    expect(variant[0]).toMatchObject({
      name: 'Renamed',
      barcode: '5012345678900',
      weightGrams: 200,
    });
  });

  it('refuses to attach rows to an archived product', async () => {
    const app = await getApp();
    await importOk([HEADER, 'Old Line,,Red,,,,,Colour=Red,,OLDL,'].join('\n'));
    const [product] = await db.select().from(products);

    await app.inject({
      method: 'POST',
      url: `/api/catalog/products/${product!.id}/archive`,
      headers: { ...admin.auth, 'idempotency-key': idemKey() },
    });

    const result = await importOk([HEADER, 'Old Line,,Blue,,,,,Colour=Blue,,,'].join('\n'));
    expect(result.committed).toBe(false);
    expect(result.errors[0]!.message).toMatch(/archived/);
  });

  /* --------------------------------------------------------------- dryRun */

  it('reports what a dry run would do and writes nothing', async () => {
    const csv = [
      HEADER,
      'Merino Socks,,Red,,,,,Colour=Red,,SOCKS,',
      'Merino Socks,,Blue,,,,,Colour=Blue,,SOCKS,',
    ].join('\n');

    const dry = await importOk(csv, { dryRun: true });
    expect(dry.dryRun).toBe(true);
    expect(dry.committed).toBe(false);
    expect(dry.productsCreated).toBe(1);
    expect(dry.variantsCreated).toBe(2);
    expect(await db.select().from(products)).toEqual([]);

    // The real run produces the same numbers the dry run promised.
    const real = await importOk(csv);
    expect(real.productsCreated).toBe(dry.productsCreated);
    expect(real.variantsCreated).toBe(dry.variantsCreated);
  });

  it('writes no audit row for a dry run and one for a real import', async () => {
    const csv = [HEADER, 'Audited,,Red,,,,,Colour=Red,,AUDIT,'].join('\n');

    await importOk(csv, { dryRun: true });
    expect(
      await db.select().from(auditLogs).where(eq(auditLogs.entityType, 'product_import')),
    ).toEqual([]);

    await importOk(csv);
    const rows = await db
      .select()
      .from(auditLogs)
      .where(eq(auditLogs.entityType, 'product_import'));
    expect(rows).toHaveLength(1);
    expect(rows[0]!.userId).toBe(admin.id);
  });

  /* ------------------------------------------------------------ the edges */

  it('accepts headers however the spreadsheet spelled them', async () => {
    const result = await importOk(
      ['Product Name,SKU,Variant Name,Weight-Grams', 'Loose Headers,LH-1,Red,50'].join('\n'),
    );
    expect(result.committed).toBe(true);
    expect(result.variantsCreated).toBe(1);
  });

  it('keeps a quoted comma inside a product name', async () => {
    const result = await importOk(
      [HEADER, '"Socks, merino",SM-1,Red,,,,,Colour=Red,,SM,'].join('\n'),
    );
    expect(result.committed).toBe(true);

    const rows = await db.select().from(products);
    expect(rows[0]!.name).toBe('Socks, merino');
  });

  it('rejects a file with no product_name column', async () => {
    const res = await importCsv('sku,qty\nA-1,4');
    expect(res.statusCode).toBe(400);
  });

  it('rejects a header-only file', async () => {
    const res = await importCsv(HEADER);
    expect(res.statusCode).toBe(400);
  });

  /* ---------------------------------------------------------- permissions */

  it('requires catalog:write', async () => {
    const finance = await createUser([ROLES.FINANCE]);
    const res = await importCsv([HEADER, 'Nope,,Red,,,,,,,NOPE,'].join('\n'), {}, finance);
    expect(res.statusCode).toBe(403);
  });

  it('replays rather than re-importing when the idempotency key repeats', async () => {
    const app = await getApp();
    const key = idemKey();
    const payload = { csv: [HEADER, 'Once Only,,Red,,,,,Colour=Red,,ONCE,'].join('\n') };

    const first = await app.inject({
      method: 'POST',
      url: '/api/catalog/products/import',
      headers: { ...admin.auth, 'idempotency-key': key },
      payload,
    });
    const second = await app.inject({
      method: 'POST',
      url: '/api/catalog/products/import',
      headers: { ...admin.auth, 'idempotency-key': key },
      payload,
    });

    expect(first.statusCode).toBe(200);
    expect(second.statusCode).toBe(200);
    expect(second.json()).toEqual(first.json());
    expect(await db.select().from(products)).toHaveLength(1);
  });
});

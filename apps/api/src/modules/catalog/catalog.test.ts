import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import { ROLES } from '@inventory/shared';
import { db } from '../../db/client';
import { productVariants, products } from '../../db/schema/index';
import { closeApp, createUser, getApp, idemKey, type TestUser } from '../../../test/helpers';

let admin: TestUser;
let warehouseUser: TestUser;

beforeEach(async () => {
  admin = await createUser([ROLES.ADMIN]);
});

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

/** Creates a product and returns its detail body. */
async function makeProduct(overrides: Record<string, unknown> = {}) {
  const res = await post('/api/catalog/products', {
    name: 'Merino Wool Socks',
    skuPrefix: 'SOCKS',
    ...overrides,
  });
  expect(res.statusCode).toBe(201);
  return res.json();
}

describe('catalog: products and variants', () => {
  afterAll(closeApp);

  it('gives every product at least one variant, even with no variations', async () => {
    const product = await makeProduct();

    expect(product.variants).toHaveLength(1);
    expect(product.variants[0].sku).toBe('SOCKS');
    expect(product.variants[0].attributes).toEqual({});
  });

  it('generates a SKU per variant from the prefix and attributes', async () => {
    const product = await makeProduct({
      variants: [
        { attributes: { Colour: 'Red', Size: 'L' } },
        { attributes: { Colour: 'Blue', Size: 'S' } },
      ],
    });

    expect(product.variants.map((v: { sku: string }) => v.sku).sort()).toEqual([
      'SOCKS-BLUE-S',
      'SOCKS-RED-L',
    ]);
  });

  it('honours a manually supplied SKU over the generated one', async () => {
    const product = await makeProduct({
      variants: [{ sku: 'LEGACY-001', attributes: { Colour: 'Red' } }],
    });

    expect(product.variants[0].sku).toBe('LEGACY-001');
  });

  it('derives a free SKU prefix when none is given', async () => {
    const first = await makeProduct({ name: 'Merino Wool Socks', skuPrefix: undefined });
    const second = await makeProduct({ name: 'Merino Wool Socks', skuPrefix: undefined });

    expect(first.skuPrefix).toBe('MERWOOSOC');
    expect(second.skuPrefix).toBe('MERWOOSOC1');
  });

  it('rejects a duplicate SKU with 409', async () => {
    await makeProduct({ variants: [{ sku: 'DUP-1', attributes: {} }] });

    const res = await post('/api/catalog/products', {
      name: 'Another product',
      skuPrefix: 'OTHER',
      variants: [{ sku: 'DUP-1', attributes: {} }],
    });

    expect(res.statusCode).toBe(409);
    expect(res.json().error.code).toBe('CONFLICT');
  });

  it('rejects a second variant with the same attribute combination', async () => {
    const product = await makeProduct({ variants: [{ attributes: { Colour: 'Red' } }] });

    const res = await post(`/api/catalog/products/${product.id}/variants`, {
      sku: 'SOCKS-RED-2',
      attributes: { Colour: 'Red' },
    });

    expect(res.statusCode).toBe(409);
  });

  it('rejects a GTIN with a bad check digit', async () => {
    const res = await post('/api/catalog/products', {
      name: 'Bad GTIN',
      skuPrefix: 'BADGTIN',
      variants: [{ attributes: {}, gtin: '5000112637923' }],
    });

    expect(res.statusCode).toBe(400);
    expect(res.json().error.message).toContain('check digit');
  });
});

describe('catalog: cartesian variant generation', () => {
  afterAll(closeApp);

  it('creates the full cartesian product of the supplied axes', async () => {
    const product = await makeProduct();

    const res = await post(`/api/catalog/products/${product.id}/variants/generate`, {
      axes: [
        { name: 'Colour', values: ['Red', 'Blue'] },
        { name: 'Size', values: ['S', 'M', 'L'] },
      ],
    });

    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.total).toBe(6);
    expect(body.created).toHaveLength(6);
    expect(body.skipped).toHaveLength(0);

    const skus = body.created.map((v: { sku: string }) => v.sku).sort();
    expect(skus).toEqual([
      'SOCKS-BLUE-L',
      'SOCKS-BLUE-M',
      'SOCKS-BLUE-S',
      'SOCKS-RED-L',
      'SOCKS-RED-M',
      'SOCKS-RED-S',
    ]);
  });

  it('skips combinations that already exist instead of failing the request', async () => {
    const product = await makeProduct({ variants: [{ attributes: { Colour: 'Red' } }] });

    const res = await post(`/api/catalog/products/${product.id}/variants/generate`, {
      axes: [{ name: 'Colour', values: ['Red', 'Blue'] }],
    });

    const body = res.json();
    expect(body.created).toHaveLength(1);
    expect(body.created[0].sku).toBe('SOCKS-BLUE');
    expect(body.skipped).toEqual([{ attributes: { Colour: 'Red' }, reason: 'already exists' }]);
  });

  it('writes nothing on a dry run', async () => {
    const product = await makeProduct();

    const res = await post(`/api/catalog/products/${product.id}/variants/generate`, {
      axes: [{ name: 'Colour', values: ['Red', 'Blue'] }],
      dryRun: true,
    });

    expect(res.json().total).toBe(2);
    expect(res.json().created).toHaveLength(0);

    const variants = await db
      .select()
      .from(productVariants)
      .where(eq(productVariants.productId, product.id));
    expect(variants).toHaveLength(1); // only the default variant
  });
});

/**
 * Phase 1 acceptance: a variant can be created, found by its barcode, archived,
 * and still resolves correctly when referenced by an existing record.
 */
describe('catalog: barcode search', () => {
  afterAll(closeApp);

  it('resolves a variant by sku, barcode and gtin', async () => {
    const product = await makeProduct({
      variants: [
        {
          sku: 'SOCKS-RED',
          barcode: '9781234567897',
          gtin: '5000112637922',
          attributes: { Colour: 'Red' },
        },
      ],
    });
    const variantId = product.variants[0].id;

    for (const [code, field] of [
      ['SOCKS-RED', 'sku'],
      ['9781234567897', 'barcode'],
      ['5000112637922', 'gtin'],
    ] as const) {
      const res = await get(`/api/search/barcode?code=${code}`);
      expect(res.statusCode, `lookup by ${field}`).toBe(200);
      expect(res.json().matchedOn).toBe(field);
      expect(res.json().variant.id).toBe(variantId);
      expect(res.json().product.id).toBe(product.id);
    }
  });

  it('still resolves an archived variant, flagged as archived', async () => {
    const product = await makeProduct({
      variants: [
        { sku: 'SOCKS-RED', barcode: '9781234567897', attributes: { Colour: 'Red' } },
        { sku: 'SOCKS-BLUE', attributes: { Colour: 'Blue' } },
      ],
    });
    const variantId = product.variants[0].id;

    const archived = await post(`/api/catalog/variants/${variantId}/archive`, {});
    expect(archived.statusCode).toBe(200);
    expect(archived.json().isArchived).toBe(true);

    // A scanner pointed at an old label must still identify the item.
    const res = await get('/api/search/barcode?code=9781234567897');
    expect(res.statusCode).toBe(200);
    expect(res.json().variant.id).toBe(variantId);
    expect(res.json().variant.isArchived).toBe(true);

    // ...but a picker asking only for live stock gets nothing.
    const strict = await get('/api/search/barcode?code=9781234567897&includeArchived=false');
    expect(strict.statusCode).toBe(404);
  });

  it('returns 404 for an unknown code', async () => {
    const res = await get('/api/search/barcode?code=NOPE-9999');
    expect(res.statusCode).toBe(404);
    expect(res.json().error.code).toBe('NOT_FOUND');
  });

  it('prefers a SKU match over a barcode match', async () => {
    // One variant's SKU is another variant's barcode; sku wins by priority.
    await makeProduct({
      variants: [{ sku: 'AMBIGUOUS', attributes: { Colour: 'Red' } }],
    });
    await post('/api/catalog/products', {
      name: 'Second product',
      skuPrefix: 'SECOND',
      variants: [{ barcode: 'AMBIGUOUS', attributes: {} }],
    });

    const res = await get('/api/search/barcode?code=AMBIGUOUS');
    expect(res.json().matchedOn).toBe('sku');
    expect(res.json().variant.sku).toBe('AMBIGUOUS');
  });
});

describe('catalog: archiving', () => {
  afterAll(closeApp);

  it('hides archived products from the list but keeps them readable by id', async () => {
    const product = await makeProduct();

    await post(`/api/catalog/products/${product.id}/archive`, {});

    const list = await get('/api/catalog/products');
    expect(list.json().data).toHaveLength(0);

    const withArchived = await get('/api/catalog/products?includeArchived=true');
    expect(withArchived.json().data).toHaveLength(1);

    // Fully readable in history, exactly as before.
    const detail = await get(`/api/catalog/products/${product.id}`);
    expect(detail.statusCode).toBe(200);
    expect(detail.json().isArchived).toBe(true);
    expect(detail.json().name).toBe('Merino Wool Socks');
  });

  it('cascades archiving a product to its variants and reverses on restore', async () => {
    const product = await makeProduct({
      variants: [{ attributes: { Colour: 'Red' } }, { attributes: { Colour: 'Blue' } }],
    });

    await post(`/api/catalog/products/${product.id}/archive`, {});

    const archivedVariants = await get(
      `/api/catalog/products/${product.id}/variants?includeArchived=true`,
    );
    expect(archivedVariants.json().every((v: { isArchived: boolean }) => v.isArchived)).toBe(true);

    await post(`/api/catalog/products/${product.id}/unarchive`, {});

    const restored = await get(`/api/catalog/products/${product.id}/variants`);
    expect(restored.json()).toHaveLength(2);
  });

  it("refuses to archive a product's last active variant", async () => {
    const product = await makeProduct();
    const variantId = product.variants[0].id;

    const res = await post(`/api/catalog/variants/${variantId}/archive`, {});

    expect(res.statusCode).toBe(400);
    expect(res.json().error.message).toContain('last active variant');
  });

  it('excludes archived warehouses from the picker but keeps them readable', async () => {
    const created = await post('/api/catalog/warehouses', { code: 'WH2', name: 'Overflow' });
    const id = created.json().id;

    await post(`/api/catalog/warehouses/${id}/archive`, {});

    const list = await get('/api/catalog/warehouses');
    expect(list.json().find((w: { id: number }) => w.id === id)).toBeUndefined();

    const byId = await get(`/api/catalog/warehouses/${id}`);
    expect(byId.statusCode).toBe(200);
    expect(byId.json().isArchived).toBe(true);
  });
});

/** Phase 1 acceptance: hard delete is impossible — the FK constraints reject it. */
describe('catalog: nothing is hard-deleted', () => {
  afterAll(closeApp);

  it('the database refuses to delete a product that has variants', async () => {
    const product = await makeProduct();

    await expect(
      db.execute(sql`delete from ${products} where ${products.id} = ${product.id}`),
    ).rejects.toMatchObject({ code: 'ER_ROW_IS_REFERENCED_2' });

    const stillThere = await db.select().from(products).where(eq(products.id, product.id));
    expect(stillThere).toHaveLength(1);
  });

  it('the database refuses to delete a category that has products', async () => {
    const category = await post('/api/catalog/categories', { name: 'Socks' });
    const categoryId = category.json().id;
    await makeProduct({ categoryId });

    await expect(
      db.execute(sql`delete from categories where id = ${categoryId}`),
    ).rejects.toMatchObject({ code: 'ER_ROW_IS_REFERENCED_2' });
  });

  it('exposes no delete route for products or variants', async () => {
    const product = await makeProduct();
    const app = await getApp();

    for (const url of [
      `/api/catalog/products/${product.id}`,
      `/api/catalog/variants/${product.variants[0].id}`,
    ]) {
      const res = await app.inject({
        method: 'DELETE',
        url,
        headers: { ...admin.auth, 'idempotency-key': idemKey() },
      });
      expect(res.statusCode, `DELETE ${url}`).toBe(404);
    }
  });
});

describe('catalog: categories', () => {
  afterAll(closeApp);

  it('builds a nested tree with materialised paths', async () => {
    const root = await post('/api/catalog/categories', { name: 'Clothing' });
    const rootId = root.json().id;
    expect(root.json().path).toBe('/');
    expect(root.json().slug).toBe('clothing');

    const child = await post('/api/catalog/categories', { name: 'Socks', parentId: rootId });
    expect(child.json().path).toBe(`/${rootId}/`);
    expect(child.json().depth).toBe(1);

    const tree = await get('/api/catalog/categories');
    expect(tree.json()).toHaveLength(1);
    expect(tree.json()[0].children).toHaveLength(1);
    expect(tree.json()[0].children[0].name).toBe('Socks');
  });

  it('rewrites descendant paths when a category is reparented', async () => {
    const a = (await post('/api/catalog/categories', { name: 'A' })).json();
    const b = (await post('/api/catalog/categories', { name: 'B' })).json();
    const child = (
      await post('/api/catalog/categories', { name: 'Child', parentId: a.id })
    ).json();
    const grandchild = (
      await post('/api/catalog/categories', { name: 'Grandchild', parentId: child.id })
    ).json();

    expect(grandchild.path).toBe(`/${a.id}/${child.id}/`);

    await patch(`/api/catalog/categories/${child.id}`, { parentId: b.id });

    const moved = await get(`/api/catalog/categories/${grandchild.id}`);
    expect(moved.json().path).toBe(`/${b.id}/${child.id}/`);
    expect(moved.json().depth).toBe(2);
  });

  it('refuses to move a category beneath its own descendant', async () => {
    const parent = (await post('/api/catalog/categories', { name: 'Parent' })).json();
    const child = (
      await post('/api/catalog/categories', { name: 'Child', parentId: parent.id })
    ).json();

    const res = await patch(`/api/catalog/categories/${parent.id}`, { parentId: child.id });

    expect(res.statusCode).toBe(400);
    expect(res.json().error.message).toContain('own descendants');
  });

  it('rejects two root categories with the same slug', async () => {
    await post('/api/catalog/categories', { name: 'Clothing' });
    const res = await post('/api/catalog/categories', { name: 'Clothing' });

    expect(res.statusCode).toBe(409);
  });

  it('refuses to archive a category that still holds products', async () => {
    const category = (await post('/api/catalog/categories', { name: 'Socks' })).json();
    await makeProduct({ categoryId: category.id });

    const res = await post(`/api/catalog/categories/${category.id}/archive`, {});

    expect(res.statusCode).toBe(400);
    expect(res.json().error.message).toContain('Move the products');
  });

  it('filters products by category, optionally including subcategories', async () => {
    const parent = (await post('/api/catalog/categories', { name: 'Clothing' })).json();
    const child = (
      await post('/api/catalog/categories', { name: 'Socks', parentId: parent.id })
    ).json();

    await makeProduct({ name: 'Parent product', skuPrefix: 'PARENT', categoryId: parent.id });
    await makeProduct({ name: 'Child product', skuPrefix: 'CHILD', categoryId: child.id });

    const direct = await get(`/api/catalog/products?categoryId=${parent.id}`);
    expect(direct.json().meta.total).toBe(1);

    const withSubs = await get(
      `/api/catalog/products?categoryId=${parent.id}&includeSubcategories=true`,
    );
    expect(withSubs.json().meta.total).toBe(2);
  });
});

describe('catalog: permissions', () => {
  afterAll(closeApp);

  it('lets a warehouse user read the catalog but not write to it', async () => {
    warehouseUser = await createUser([ROLES.WAREHOUSE]);

    const read = await get('/api/catalog/products', warehouseUser);
    expect(read.statusCode).toBe(200);

    const write = await post(
      '/api/catalog/products',
      { name: 'Nope', skuPrefix: 'NOPE' },
      warehouseUser,
    );
    expect(write.statusCode).toBe(403);
    expect(write.json().error.details).toEqual({ required: 'catalog:write' });
  });

  it('rejects a mutation with no Idempotency-Key', async () => {
    const app = await getApp();
    const res = await app.inject({
      method: 'POST',
      url: '/api/catalog/products',
      headers: admin.auth,
      payload: { name: 'No key', skuPrefix: 'NOKEY' },
    });

    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe('IDEMPOTENCY_KEY_REQUIRED');
  });

  it('replays a product creation instead of creating it twice', async () => {
    const app = await getApp();
    const key = idemKey();
    const payload = { name: 'Replayed', skuPrefix: 'REPLAY' };

    const first = await app.inject({
      method: 'POST',
      url: '/api/catalog/products',
      headers: { ...admin.auth, 'idempotency-key': key },
      payload,
    });
    const second = await app.inject({
      method: 'POST',
      url: '/api/catalog/products',
      headers: { ...admin.auth, 'idempotency-key': key },
      payload,
    });

    expect(first.statusCode).toBe(201);
    expect(second.headers['idempotent-replay']).toBe('true');
    expect(second.json().id).toBe(first.json().id);

    const rows = await db.select().from(products).where(eq(products.skuPrefix, 'REPLAY'));
    expect(rows).toHaveLength(1);
  });
});

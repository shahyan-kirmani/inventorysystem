import { expect, test, type APIRequestContext } from '@playwright/test';

/**
 * The full order lifecycle, end to end.
 *
 * The UI half proves a real person can sign in and read the numbers; the API
 * half drives the lifecycle and asserts the stock effects, because that is where
 * the money is. Both run against the same live server and database.
 */

const ADMIN_EMAIL = process.env.SEED_ADMIN_EMAIL ?? 'admin@example.com';
const ADMIN_PASSWORD = process.env.SEED_ADMIN_PASSWORD ?? 'ChangeMe_Admin_2026!';

/** An authenticated API client sharing the server the browser is talking to. */
async function apiClient(request: APIRequestContext): Promise<{
  get: <T>(path: string) => Promise<T>;
  post: <T>(path: string, body?: unknown) => Promise<T>;
}> {
  const login = await request.post('/api/auth/login', {
    data: { email: ADMIN_EMAIL, password: ADMIN_PASSWORD },
  });
  expect(login.ok(), 'seeded admin should be able to log in').toBeTruthy();
  const { accessToken } = await login.json();

  const headers = { authorization: `Bearer ${accessToken}` };

  return {
    get: async <T>(path: string): Promise<T> => {
      const res = await request.get(path, { headers });
      expect(res.ok(), `GET ${path} -> ${res.status()}`).toBeTruthy();
      return res.json() as Promise<T>;
    },
    post: async <T>(path: string, body?: unknown): Promise<T> => {
      const res = await request.post(path, {
        headers: { ...headers, 'idempotency-key': crypto.randomUUID() },
        data: body ?? {},
      });
      expect(res.ok(), `POST ${path} -> ${res.status()} ${await res.text()}`).toBeTruthy();
      return res.json() as Promise<T>;
    },
  };
}

test.describe('order lifecycle', () => {
  test('sign in and read the dashboard', async ({ page }) => {
    await page.goto('/login');

    await page.getByLabel('Email').fill(ADMIN_EMAIL);
    await page.getByLabel('Password').fill(ADMIN_PASSWORD);
    await page.getByRole('button', { name: 'Sign in' }).click();

    await expect(page).toHaveURL('/');
    await expect(page.getByRole('heading', { name: 'Dashboard' })).toBeVisible();
  });

  test('products list and the variant drawer render real data', async ({ page }) => {
    await page.goto('/login');
    await page.getByLabel('Email').fill(ADMIN_EMAIL);
    await page.getByLabel('Password').fill(ADMIN_PASSWORD);
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page).toHaveURL('/');

    await page.getByRole('link', { name: 'Products' }).click();
    await expect(page.getByRole('heading', { name: 'Products' })).toBeVisible();

    // The demo seed guarantees at least one product.
    await page.getByRole('button', { name: 'Variants' }).first().click();
    await expect(page.getByRole('dialog')).toBeVisible();
  });

  test('the stock page reports a reconciled ledger', async ({ page }) => {
    await page.goto('/login');
    await page.getByLabel('Email').fill(ADMIN_EMAIL);
    await page.getByLabel('Password').fill(ADMIN_PASSWORD);
    await page.getByRole('button', { name: 'Sign in' }).click();

    await page.getByRole('link', { name: 'Stock' }).click();
    await expect(page.getByText('Ledger reconciles with stock levels.')).toBeVisible();
  });

  /**
   * receive -> confirm -> dispatch -> return, asserting the stock effect at
   * every step. This is the invariant chain the whole system exists to protect.
   */
  test('receive, confirm, dispatch and return moves stock correctly', async ({ request }) => {
    const api = await apiClient(request);

    const warehouses = await api.get<{ id: number; code: string }[]>('/api/catalog/warehouses');
    const warehouse = warehouses.find((w) => w.code === 'MAIN') ?? warehouses[0]!;

    const platforms = await api.get<{ id: number; code: string }[]>('/api/sales/platforms');
    const platform = platforms[0]!;

    const products = await api.get<{ data: { id: number }[] }>(
      '/api/catalog/products?pageSize=1',
    );
    const product = await api.get<{ variants: { id: number; sku: string }[] }>(
      `/api/catalog/products/${products.data[0]!.id}`,
    );
    const variant = product.variants[0]!;

    const stockOf = async (): Promise<{ onHand: number; reserved: number; available: number }> => {
      const levels = await api.get<{
        data: { warehouseId: number; onHand: number; reserved: number; available: number }[];
      }>(`/api/inventory/stock?variantId=${variant.id}`);
      return (
        levels.data.find((row) => row.warehouseId === warehouse.id) ?? {
          onHand: 0,
          reserved: 0,
          available: 0,
        }
      );
    };

    // --- receive ------------------------------------------------------------
    const before = await stockOf();
    await api.post('/api/inventory/receipts', {
      warehouseId: warehouse.id,
      lines: [{ variantId: variant.id, qty: 20, unitCost: '5.0000' }],
    });

    const received = await stockOf();
    expect(received.onHand).toBe(before.onHand + 20);

    // --- confirm: reserved rises, on_hand does not --------------------------
    const order = await api.post<{
      id: number;
      status: string;
      lines: { id: number }[];
    }>('/api/orders', {
      platformId: platform.id,
      warehouseId: warehouse.id,
      lines: [{ variantId: variant.id, qtyOrdered: 4, unitPrice: '19.9900' }],
      confirm: true,
    });

    expect(order.status).toBe('confirmed');
    const confirmed = await stockOf();
    expect(confirmed.onHand).toBe(received.onHand);
    expect(confirmed.reserved).toBe(received.reserved + 4);
    expect(confirmed.available).toBe(received.available - 4);

    // --- dispatch: on_hand and reserved both fall, COGS is snapshotted ------
    await api.post(`/api/orders/${order.id}/shipments`, {
      lines: [{ orderLineId: order.lines[0]!.id, qty: 4 }],
      carrier: 'Royal Mail',
    });

    const dispatched = await stockOf();
    expect(dispatched.onHand).toBe(confirmed.onHand - 4);
    expect(dispatched.reserved).toBe(confirmed.reserved - 4);

    const afterDispatch = await api.get<{
      status: string;
      lines: { cogsUnit: string | null }[];
    }>(`/api/orders/${order.id}`);
    expect(afterDispatch.status).toBe('dispatched');
    expect(afterDispatch.lines[0]!.cogsUnit).not.toBeNull();

    // --- return one sellable unit ------------------------------------------
    await api.post(`/api/orders/${order.id}/returns`, {
      reason: 'e2e: customer returned one',
      lines: [{ orderLineId: order.lines[0]!.id, qty: 1, condition: 'sellable' }],
    });

    const returned = await stockOf();
    expect(returned.onHand).toBe(dispatched.onHand + 1);

    // --- the ledger still reconciles ---------------------------------------
    const reconcile = await api.get<{ ok: boolean; drift: unknown[] }>(
      '/api/inventory/reconcile',
    );
    expect(reconcile.ok, 'ledger must reconcile after the whole lifecycle').toBe(true);
    expect(reconcile.drift).toHaveLength(0);
  });

  test('over-reserving is refused with a clear error', async ({ request }) => {
    const api = await apiClient(request);

    const warehouses = await api.get<{ id: number; code: string }[]>('/api/catalog/warehouses');
    const warehouse = warehouses[0]!;
    const platforms = await api.get<{ id: number }[]>('/api/sales/platforms');
    const products = await api.get<{ data: { id: number }[] }>('/api/catalog/products?pageSize=1');
    const product = await api.get<{ variants: { id: number }[] }>(
      `/api/catalog/products/${products.data[0]!.id}`,
    );

    const login = await request.post('/api/auth/login', {
      data: { email: ADMIN_EMAIL, password: ADMIN_PASSWORD },
    });
    const { accessToken } = await login.json();

    const res = await request.post('/api/orders', {
      headers: {
        authorization: `Bearer ${accessToken}`,
        'idempotency-key': crypto.randomUUID(),
      },
      data: {
        platformId: platforms[0]!.id,
        warehouseId: warehouse.id,
        lines: [{ variantId: product.variants[0]!.id, qtyOrdered: 999_999, unitPrice: '1.0000' }],
        confirm: true,
      },
    });

    expect(res.status()).toBe(422);
    expect((await res.json()).error.code).toBe('INSUFFICIENT_STOCK');
  });
});

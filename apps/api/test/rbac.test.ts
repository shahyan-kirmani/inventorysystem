import { afterAll, describe, expect, it } from 'vitest';
import { ROLES } from '@inventory/shared';
import { closeApp, createUser, getApp, idemKey, TEST_PASSWORD } from './helpers';

/** Phase 0 acceptance: a finance user gets 403 on an admin-only route. */
describe('rbac', () => {
  afterAll(closeApp);

  it('allows an admin through an admin-only route', async () => {
    const app = await getApp();
    const admin = await createUser([ROLES.ADMIN]);

    const res = await app.inject({ method: 'GET', url: '/api/admin/users', headers: admin.auth });

    expect(res.statusCode).toBe(200);
    expect(res.json().data.length).toBeGreaterThan(0);
  });

  it('returns 403 for a finance user on an admin-only route', async () => {
    const app = await getApp();
    const finance = await createUser([ROLES.FINANCE]);

    const res = await app.inject({ method: 'GET', url: '/api/admin/users', headers: finance.auth });

    expect(res.statusCode).toBe(403);
    expect(res.json().error.code).toBe('FORBIDDEN');
    expect(res.json().error.details).toEqual({ required: 'user:read' });
  });

  it('returns 403 for a warehouse user creating a user', async () => {
    const app = await getApp();
    const warehouse = await createUser([ROLES.WAREHOUSE]);

    const res = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      headers: { ...warehouse.auth, 'idempotency-key': idemKey() },
      payload: {
        email: 'blocked@test.local',
        password: TEST_PASSWORD,
        name: 'Blocked',
        roles: [ROLES.WAREHOUSE],
      },
    });

    expect(res.statusCode).toBe(403);
  });

  it('grants finance read access to settlement-scoped data but not writes to stock', async () => {
    const app = await getApp();
    const finance = await createUser([ROLES.FINANCE]);

    const me = await app.inject({ method: 'GET', url: '/api/auth/me', headers: finance.auth });
    const permissions: string[] = me.json().permissions;

    expect(permissions).toContain('settlement:read');
    expect(permissions).toContain('stock:read');
    expect(permissions).not.toContain('stock:adjust');
  });
});

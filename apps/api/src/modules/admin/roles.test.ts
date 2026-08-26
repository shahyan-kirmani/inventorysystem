import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import {
  PERMISSIONS,
  ROLES,
  type AdminUserListItem,
  type Paginated,
  type PublicUser,
  type RoleSummary,
} from '@inventory/shared';
import { db } from '../../db/client';
import { auditLogs, refreshTokens } from '../../db/schema/index';
import { closeApp, createUser, getApp, idemKey, type TestUser } from '../../../test/helpers';

let admin: TestUser;

beforeEach(async () => {
  admin = await createUser([ROLES.ADMIN]);
});

afterAll(async () => {
  await closeApp();
});

async function setRoles(userId: number, roles: string[], user: TestUser = admin) {
  const app = await getApp();
  return app.inject({
    method: 'PUT',
    url: `/api/admin/users/${userId}/roles`,
    headers: { ...user.auth, 'idempotency-key': idemKey() },
    payload: { roles },
  });
}

async function listUsers(user: TestUser = admin) {
  const app = await getApp();
  const res = await app.inject({
    method: 'GET',
    url: '/api/admin/users',
    headers: user.auth,
  });
  expect(res.statusCode, res.body).toBe(200);
  return res.json() as Paginated<AdminUserListItem>;
}

describe('users and roles administration', () => {
  /* ---------------------------------------------------------- role catalogue */

  it('lists the roles with their permissions and how many hold each', async () => {
    const app = await getApp();
    const res = await app.inject({
      method: 'GET',
      url: '/api/admin/roles',
      headers: admin.auth,
    });

    expect(res.statusCode).toBe(200);
    const roles = res.json() as RoleSummary[];

    expect(roles.map((r) => r.code).sort()).toEqual(['admin', 'finance', 'manager', 'warehouse']);

    const adminRole = roles.find((r) => r.code === ROLES.ADMIN)!;
    expect(adminRole.permissions).toContain(PERMISSIONS.ROLE_MANAGE);
    expect(adminRole.userCount).toBe(1);
    expect(adminRole.description).not.toBe('');

    const warehouse = roles.find((r) => r.code === ROLES.WAREHOUSE)!;
    expect(warehouse.permissions).toContain(PERMISSIONS.STOCK_RECEIVE);
    expect(warehouse.permissions).not.toContain(PERMISSIONS.SETTLEMENT_WRITE);
  });

  /* --------------------------------------------------------------- listing */

  it('returns each user with the roles they hold', async () => {
    const operator = await createUser([ROLES.WAREHOUSE]);

    const page = await listUsers();
    const row = page.data.find((u) => u.id === operator.id)!;

    expect(row.roles).toEqual([ROLES.WAREHOUSE]);
    expect(row.isActive).toBe(true);
    expect(row).not.toHaveProperty('passwordHash');
  });

  /* ---------------------------------------------------------- assignment */

  it('replaces the whole role set rather than adding to it', async () => {
    const user = await createUser([ROLES.WAREHOUSE]);

    const res = await setRoles(user.id, [ROLES.FINANCE, ROLES.MANAGER]);
    expect(res.statusCode, res.body).toBe(200);

    const updated = res.json() as PublicUser;
    expect(updated.roles.sort()).toEqual([ROLES.FINANCE, ROLES.MANAGER].sort());
    expect(updated.roles).not.toContain(ROLES.WAREHOUSE);
    expect(updated.permissions).toContain(PERMISSIONS.SETTLEMENT_WRITE);
  });

  it('rejects an unknown role code', async () => {
    const user = await createUser([ROLES.WAREHOUSE]);
    const res = await setRoles(user.id, ['wizard']);
    expect(res.statusCode).toBe(400);
  });

  it('rejects an empty role list', async () => {
    const user = await createUser([ROLES.WAREHOUSE]);
    const res = await setRoles(user.id, []);
    expect(res.statusCode).toBe(400);
  });

  it('404s for a user that does not exist', async () => {
    const res = await setRoles(999_999, [ROLES.FINANCE]);
    expect(res.statusCode).toBe(404);
  });

  /* ------------------------------------------------------ the lockout guard */

  it('refuses to demote the last active administrator', async () => {
    const res = await setRoles(admin.id, [ROLES.FINANCE]);

    expect(res.statusCode).toBe(400);
    expect(res.json().error.message).toMatch(/last active administrator/i);

    // Still an admin.
    expect((await listUsers()).data.find((u) => u.id === admin.id)!.roles).toContain(ROLES.ADMIN);
  });

  it('allows the demotion once a second administrator exists', async () => {
    const second = await createUser([ROLES.ADMIN]);
    void second;

    const res = await setRoles(admin.id, [ROLES.FINANCE]);
    expect(res.statusCode, res.body).toBe(200);
  });

  it('refuses to deactivate the last active administrator', async () => {
    const app = await getApp();
    const res = await app.inject({
      method: 'PATCH',
      url: `/api/admin/users/${admin.id}/active`,
      headers: { ...admin.auth, 'idempotency-key': idemKey() },
      payload: { isActive: false },
    });

    expect(res.statusCode).toBe(400);
    expect(res.json().error.message).toMatch(/last active administrator/i);
  });

  it('does not count a deactivated administrator as cover', async () => {
    const app = await getApp();
    const spare = await createUser([ROLES.ADMIN]);

    await app.inject({
      method: 'PATCH',
      url: `/api/admin/users/${spare.id}/active`,
      headers: { ...admin.auth, 'idempotency-key': idemKey() },
      payload: { isActive: false },
    });

    const res = await setRoles(admin.id, [ROLES.FINANCE]);
    expect(res.statusCode).toBe(400);
  });

  /* ------------------------------------------------------------- sessions */

  it('revokes the demoted user’s sessions so the change takes effect at once', async () => {
    const user = await createUser([ROLES.MANAGER]);

    const live = await db
      .select()
      .from(refreshTokens)
      .where(eq(refreshTokens.userId, user.id));
    expect(live.some((row) => row.revokedAt === null)).toBe(true);

    await setRoles(user.id, [ROLES.FINANCE]);

    const after = await db
      .select()
      .from(refreshTokens)
      .where(eq(refreshTokens.userId, user.id));
    expect(after.every((row) => row.revokedAt !== null)).toBe(true);

    // The old refresh cookie can no longer mint a new access token.
    const app = await getApp();
    const refreshed = await app.inject({
      method: 'POST',
      url: '/api/auth/refresh',
      headers: { cookie: user.refreshCookie },
    });
    expect(refreshed.statusCode).toBe(401);
  });

  /* ---------------------------------------------------------------- audit */

  it('records the before and after roles in the audit log', async () => {
    const user = await createUser([ROLES.WAREHOUSE]);
    await setRoles(user.id, [ROLES.FINANCE]);

    const rows = await db
      .select()
      .from(auditLogs)
      .where(eq(auditLogs.entityId, String(user.id)));

    const change = rows.find((row) => row.action === 'update')!;
    expect(change.before).toEqual({ roles: [ROLES.WAREHOUSE] });
    expect(change.after).toEqual({ roles: [ROLES.FINANCE] });
    expect(change.userId).toBe(admin.id);
  });

  /* ---------------------------------------------------------- permissions */

  it('needs role:manage to assign roles, which only admin holds', async () => {
    const manager = await createUser([ROLES.MANAGER]);
    const target = await createUser([ROLES.WAREHOUSE]);

    const res = await setRoles(target.id, [ROLES.FINANCE], manager);
    expect(res.statusCode).toBe(403);
  });

  it('needs user:read to list users or roles', async () => {
    const app = await getApp();
    const warehouse = await createUser([ROLES.WAREHOUSE]);

    for (const url of ['/api/admin/users', '/api/admin/roles']) {
      const res = await app.inject({ method: 'GET', url, headers: warehouse.auth });
      expect(res.statusCode, url).toBe(403);
    }
  });

  it('lets a manager read the user list without being able to change it', async () => {
    const manager = await createUser([ROLES.MANAGER]);
    expect((await listUsers(manager)).data.length).toBeGreaterThan(0);
  });
});

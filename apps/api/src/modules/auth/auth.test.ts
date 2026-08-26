import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { PERMISSIONS, ROLES } from '@inventory/shared';
import { db } from '../../db/client';
import { auditLogs, refreshTokens } from '../../db/schema/index';
import { closeApp, createUser, getApp, idemKey, TEST_PASSWORD } from '../../../test/helpers';

describe('auth', () => {
  afterAll(closeApp);

  it('logs in and returns the caller roles and permissions', async () => {
    const app = await getApp();
    const finance = await createUser([ROLES.FINANCE]);

    const res = await app.inject({ method: 'GET', url: '/api/auth/me', headers: finance.auth });

    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.roles).toEqual([ROLES.FINANCE]);
    expect(body.permissions).toContain(PERMISSIONS.SETTLEMENT_READ);
    expect(body.permissions).not.toContain(PERMISSIONS.USER_WRITE);
  });

  it('rejects a wrong password with 401 and no session', async () => {
    const app = await getApp();
    const user = await createUser([ROLES.ADMIN]);

    const res = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { email: user.email, password: 'not-the-password' },
    });

    expect(res.statusCode).toBe(401);
    expect(res.json().error.code).toBe('INVALID_CREDENTIALS');
  });

  it('rejects an unauthenticated request to a protected route', async () => {
    const app = await getApp();
    const res = await app.inject({ method: 'GET', url: '/api/auth/me' });
    expect(res.statusCode).toBe(401);
    expect(res.json().error.code).toBe('UNAUTHENTICATED');
  });

  it('rotates the refresh token and revokes the presented one', async () => {
    const app = await getApp();
    const user = await createUser([ROLES.MANAGER]);

    const first = await app.inject({
      method: 'POST',
      url: '/api/auth/refresh',
      headers: { cookie: user.refreshCookie },
    });

    expect(first.statusCode).toBe(200);
    const rows = await db.select().from(refreshTokens).where(eq(refreshTokens.userId, user.id));
    expect(rows).toHaveLength(2);
    expect(rows.filter((r) => r.revokedAt !== null)).toHaveLength(1);
  });

  it('revokes the whole family when a used refresh token is replayed', async () => {
    const app = await getApp();
    const user = await createUser([ROLES.MANAGER]);

    await app.inject({
      method: 'POST',
      url: '/api/auth/refresh',
      headers: { cookie: user.refreshCookie },
    });

    const replay = await app.inject({
      method: 'POST',
      url: '/api/auth/refresh',
      headers: { cookie: user.refreshCookie },
    });

    expect(replay.statusCode).toBe(401);
    const rows = await db.select().from(refreshTokens).where(eq(refreshTokens.userId, user.id));
    expect(rows.every((r) => r.revokedAt !== null)).toBe(true);
  });

  it('registering a user writes an audit_logs row naming the actor', async () => {
    const app = await getApp();
    const admin = await createUser([ROLES.ADMIN]);

    const res = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      headers: { ...admin.auth, 'idempotency-key': idemKey() },
      payload: {
        email: 'new.user@test.local',
        password: TEST_PASSWORD,
        name: 'New User',
        roles: [ROLES.WAREHOUSE],
      },
    });

    expect(res.statusCode).toBe(201);
    const created = res.json();

    const logs = await db
      .select()
      .from(auditLogs)
      .where(and(eq(auditLogs.entityType, 'user'), eq(auditLogs.entityId, String(created.id))));

    expect(logs).toHaveLength(1);
    expect(logs[0]!.action).toBe('create');
    expect(logs[0]!.userId).toBe(admin.id);
    expect(logs[0]!.requestId).toBeTruthy();
  });
});

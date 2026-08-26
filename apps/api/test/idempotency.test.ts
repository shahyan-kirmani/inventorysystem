import { afterAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { ROLES } from '@inventory/shared';
import { db } from '../src/db/client';
import { users } from '../src/db/schema/index';
import { closeApp, createUser, getApp, idemKey, TEST_PASSWORD } from './helpers';

/**
 * Phase 0 acceptance: replaying a request with the same Idempotency-Key returns
 * the cached response without re-executing.
 */
describe('idempotency', () => {
  afterAll(closeApp);

  it('serves a replay from cache and creates only one user', async () => {
    const app = await getApp();
    const admin = await createUser([ROLES.ADMIN]);
    const key = idemKey();
    const payload = {
      email: 'replay@test.local',
      password: TEST_PASSWORD,
      name: 'Replay',
      roles: [ROLES.WAREHOUSE],
    };

    const first = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      headers: { ...admin.auth, 'idempotency-key': key },
      payload,
    });
    expect(first.statusCode).toBe(201);

    const second = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      headers: { ...admin.auth, 'idempotency-key': key },
      payload,
    });

    expect(second.statusCode).toBe(201);
    expect(second.headers['idempotent-replay']).toBe('true');
    expect(second.json()).toEqual(first.json());

    const rows = await db.select().from(users).where(eq(users.email, 'replay@test.local'));
    expect(rows).toHaveLength(1);
  });

  it('rejects a mutating request with no Idempotency-Key', async () => {
    const app = await getApp();
    const admin = await createUser([ROLES.ADMIN]);

    const res = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      headers: admin.auth,
      payload: {
        email: 'nokey@test.local',
        password: TEST_PASSWORD,
        name: 'No Key',
        roles: [ROLES.WAREHOUSE],
      },
    });

    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe('IDEMPOTENCY_KEY_REQUIRED');
  });

  it('rejects the same key reused with a different body', async () => {
    const app = await getApp();
    const admin = await createUser([ROLES.ADMIN]);
    const key = idemKey();

    await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      headers: { ...admin.auth, 'idempotency-key': key },
      payload: { email: 'a@test.local', password: TEST_PASSWORD, name: 'A', roles: [ROLES.WAREHOUSE] },
    });

    const res = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      headers: { ...admin.auth, 'idempotency-key': key },
      payload: { email: 'b@test.local', password: TEST_PASSWORD, name: 'B', roles: [ROLES.WAREHOUSE] },
    });

    expect(res.statusCode).toBe(409);
    expect(res.json().error.code).toBe('IDEMPOTENCY_KEY_REUSED');
  });

  it('does not double-execute when two identical requests race', async () => {
    const app = await getApp();
    const admin = await createUser([ROLES.ADMIN]);
    const key = idemKey();
    const payload = {
      email: 'race@test.local',
      password: TEST_PASSWORD,
      name: 'Race',
      roles: [ROLES.WAREHOUSE],
    };

    // Genuinely parallel — the unique index on the key is what makes this safe.
    const results = await Promise.all([
      app.inject({
        method: 'POST',
        url: '/api/auth/register',
        headers: { ...admin.auth, 'idempotency-key': key },
        payload,
      }),
      app.inject({
        method: 'POST',
        url: '/api/auth/register',
        headers: { ...admin.auth, 'idempotency-key': key },
        payload,
      }),
    ]);

    const created = results.filter((r) => r.statusCode === 201);
    const rejected = results.filter((r) => r.statusCode === 409);

    expect(created.length + rejected.length).toBe(2);
    expect(created.length).toBeGreaterThanOrEqual(1);

    const rows = await db.select().from(users).where(eq(users.email, 'race@test.local'));
    expect(rows).toHaveLength(1);
  });
});

import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { RoleCode } from '@inventory/shared';
import { buildApp } from '../src/app';
import { db } from '../src/db/client';
import { createUserWithRoles } from '../src/db/seed-fns';

export const TEST_PASSWORD = 'test_password_12345';

let app: FastifyInstance | null = null;

/** One Fastify instance per file; state lives in the database, not the app. */
export async function getApp(): Promise<FastifyInstance> {
  if (!app) app = await buildApp();
  await app.ready();
  return app;
}

export async function closeApp(): Promise<void> {
  await app?.close();
  app = null;
}

export interface TestUser {
  id: number;
  email: string;
  accessToken: string;
  refreshCookie: string;
  /** Authorization header, ready to spread into an inject() call. */
  auth: { authorization: string };
}

export async function createUser(roles: RoleCode[], email?: string): Promise<TestUser> {
  const address = email ?? `${randomUUID()}@test.local`;
  const id = await createUserWithRoles(db, {
    email: address,
    name: 'Test User',
    password: TEST_PASSWORD,
    roles,
  });
  return login(address, id);
}

export async function login(email: string, id?: number): Promise<TestUser> {
  const instance = await getApp();
  const res = await instance.inject({
    method: 'POST',
    url: '/api/auth/login',
    payload: { email, password: TEST_PASSWORD },
  });
  if (res.statusCode !== 200) {
    throw new Error(`login failed for ${email}: ${res.statusCode} ${res.body}`);
  }
  const body = res.json();
  const setCookie = res.headers['set-cookie'];
  const cookieHeader = Array.isArray(setCookie) ? setCookie[0]! : String(setCookie ?? '');
  return {
    id: id ?? body.user.id,
    email,
    accessToken: body.accessToken,
    refreshCookie: cookieHeader.split(';')[0]!,
    auth: { authorization: `Bearer ${body.accessToken}` },
  };
}

/** A fresh Idempotency-Key. Tests that check replay reuse one deliberately. */
export function idemKey(): string {
  return randomUUID();
}

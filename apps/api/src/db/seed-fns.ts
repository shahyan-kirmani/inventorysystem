import { eq, inArray } from 'drizzle-orm';
import {
  ALL_PERMISSIONS,
  ROLES,
  ROLE_DESCRIPTIONS,
  ROLE_PERMISSIONS,
  type RoleCode,
} from '@inventory/shared';
import type { DbOrTx } from './client';
import { permissions, rolePermissions, roles, userRoles, users } from './schema/index';
import { hashPassword } from '../lib/password';

const ROLE_NAMES: Record<RoleCode, string> = {
  admin: 'Administrator',
  manager: 'Manager',
  warehouse: 'Warehouse',
  finance: 'Finance',
};

/** Idempotent: safe to run against a seeded database. */
export async function seedRbac(tx: DbOrTx): Promise<void> {
  const existingPerms = await tx.select().from(permissions);
  const knownPerms = new Set(existingPerms.map((p) => p.code));
  const missingPerms = ALL_PERMISSIONS.filter((code) => !knownPerms.has(code));
  if (missingPerms.length > 0) {
    await tx.insert(permissions).values(missingPerms.map((code) => ({ code })));
  }

  const existingRoles = await tx.select().from(roles);
  const knownRoles = new Set(existingRoles.map((r) => r.code));
  const missingRoles = (Object.values(ROLES) as RoleCode[]).filter((c) => !knownRoles.has(c));
  if (missingRoles.length > 0) {
    await tx.insert(roles).values(
      missingRoles.map((code) => ({
        code,
        name: ROLE_NAMES[code],
        description: ROLE_DESCRIPTIONS[code],
      })),
    );
  }

  const permRows = await tx.select().from(permissions);
  const permIdByCode = new Map(permRows.map((p) => [p.code, p.id]));
  const roleRows = await tx.select().from(roles);
  const roleIdByCode = new Map(roleRows.map((r) => [r.code, r.id]));

  const existingLinks = await tx.select().from(rolePermissions);
  const linked = new Set(existingLinks.map((l) => `${l.roleId}:${l.permissionId}`));

  const toLink: { roleId: number; permissionId: number }[] = [];
  for (const [roleCode, codes] of Object.entries(ROLE_PERMISSIONS)) {
    const roleId = roleIdByCode.get(roleCode);
    if (roleId === undefined) continue;
    for (const code of codes) {
      const permissionId = permIdByCode.get(code);
      if (permissionId === undefined) continue;
      if (!linked.has(`${roleId}:${permissionId}`)) toLink.push({ roleId, permissionId });
    }
  }
  if (toLink.length > 0) await tx.insert(rolePermissions).values(toLink);
}

export interface SeededAdmin {
  created: boolean;
  email: string;
  password: string;
  id: number;
}

export async function seedAdminUser(
  tx: DbOrTx,
  email = process.env.SEED_ADMIN_EMAIL ?? 'admin@example.com',
  password = process.env.SEED_ADMIN_PASSWORD ?? 'ChangeMe_Admin_2026!',
): Promise<SeededAdmin> {
  const existing = await tx.select().from(users).where(eq(users.email, email)).limit(1);
  if (existing[0]) {
    return { created: false, email, password: '(unchanged)', id: existing[0].id };
  }

  const [res] = await tx.insert(users).values({
    email,
    name: 'Administrator',
    passwordHash: await hashPassword(password),
  });

  const adminRole = await tx.select().from(roles).where(eq(roles.code, ROLES.ADMIN)).limit(1);
  if (adminRole[0]) {
    await tx.insert(userRoles).values({ userId: res.insertId, roleId: adminRole[0].id });
  }

  return { created: true, email, password, id: res.insertId };
}

/** Creates a user holding exactly the given roles. Used by seeds and tests. */
export async function createUserWithRoles(
  tx: DbOrTx,
  input: { email: string; name: string; password: string; roles: RoleCode[] },
): Promise<number> {
  const [res] = await tx.insert(users).values({
    email: input.email,
    name: input.name,
    passwordHash: await hashPassword(input.password),
  });

  const roleRows = await tx.select().from(roles).where(inArray(roles.code, input.roles));
  if (roleRows.length > 0) {
    await tx.insert(userRoles).values(roleRows.map((r) => ({ userId: res.insertId, roleId: r.id })));
  }
  return res.insertId;
}

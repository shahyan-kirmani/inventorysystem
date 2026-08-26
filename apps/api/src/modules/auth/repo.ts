import { and, count, eq, inArray, isNull, ne, sql } from 'drizzle-orm';
import type { PermissionCode, RoleCode } from '@inventory/shared';
import { db, type DbOrTx } from '../../db/client';
import {
  permissions,
  refreshTokens,
  rolePermissions,
  roles,
  userRoles,
  users,
} from '../../db/schema/index';

/** Queries only. No business rules. */

export async function findUserByEmail(email: string, tx: DbOrTx = db) {
  const rows = await tx.select().from(users).where(eq(users.email, email)).limit(1);
  return rows[0] ?? null;
}

export async function findUserById(id: number, tx: DbOrTx = db) {
  const rows = await tx.select().from(users).where(eq(users.id, id)).limit(1);
  return rows[0] ?? null;
}

export async function insertUser(
  values: { email: string; name: string; passwordHash: string },
  tx: DbOrTx = db,
): Promise<number> {
  const [res] = await tx.insert(users).values(values);
  return res.insertId;
}

export async function touchLastLogin(userId: number, tx: DbOrTx = db) {
  await tx
    .update(users)
    .set({ lastLoginAt: sql`CURRENT_TIMESTAMP(3)` })
    .where(eq(users.id, userId));
}

export async function findRolesByCodes(codes: readonly string[], tx: DbOrTx = db) {
  if (codes.length === 0) return [];
  return tx.select().from(roles).where(inArray(roles.code, [...codes]));
}

export async function assignRoles(userId: number, roleIds: readonly number[], tx: DbOrTx = db) {
  if (roleIds.length === 0) return;
  await tx.insert(userRoles).values(roleIds.map((roleId) => ({ userId, roleId })));
}

/**
 * Role codes and the flattened permission codes they grant.
 *
 * The codes are cast to their unions on the way out: both tables are seeded from
 * the constants in packages/shared and nothing else writes to them, so a row
 * holding a code outside the union would mean the seed and the code have
 * diverged — a deployment bug, not a runtime case to handle here.
 */
export async function loadUserAccess(
  userId: number,
  tx: DbOrTx = db,
): Promise<{ roles: RoleCode[]; permissions: PermissionCode[] }> {
  const roleRows = await tx
    .select({ code: roles.code })
    .from(userRoles)
    .innerJoin(roles, eq(roles.id, userRoles.roleId))
    .where(eq(userRoles.userId, userId));

  const permissionRows = await tx
    .selectDistinct({ code: permissions.code })
    .from(userRoles)
    .innerJoin(rolePermissions, eq(rolePermissions.roleId, userRoles.roleId))
    .innerJoin(permissions, eq(permissions.id, rolePermissions.permissionId))
    .where(eq(userRoles.userId, userId));

  return {
    roles: roleRows.map((r) => r.code) as RoleCode[],
    permissions: permissionRows.map((p) => p.code) as PermissionCode[],
  };
}

export async function insertRefreshToken(
  values: {
    userId: number;
    tokenHash: string;
    familyId: string;
    expiresAt: string;
    userAgent?: string | null;
    ip?: string | null;
  },
  tx: DbOrTx = db,
): Promise<number> {
  const [res] = await tx.insert(refreshTokens).values(values);
  return res.insertId;
}

export async function findLiveRefreshToken(tokenHash: string, tx: DbOrTx = db) {
  const rows = await tx
    .select()
    .from(refreshTokens)
    .where(eq(refreshTokens.tokenHash, tokenHash))
    .limit(1);
  return rows[0] ?? null;
}

export async function revokeRefreshToken(
  id: number,
  replacedById: number | null,
  tx: DbOrTx = db,
) {
  await tx
    .update(refreshTokens)
    .set({ revokedAt: sql`CURRENT_TIMESTAMP(3)`, replacedById })
    .where(and(eq(refreshTokens.id, id), isNull(refreshTokens.revokedAt)));
}

/** Reuse of a revoked token means the family is compromised — kill all of it. */
export async function revokeFamily(familyId: string, tx: DbOrTx = db) {
  await tx
    .update(refreshTokens)
    .set({ revokedAt: sql`CURRENT_TIMESTAMP(3)` })
    .where(and(eq(refreshTokens.familyId, familyId), isNull(refreshTokens.revokedAt)));
}

export async function replaceRoles(
  userId: number,
  roleIds: readonly number[],
  tx: DbOrTx = db,
) {
  await tx.delete(userRoles).where(eq(userRoles.userId, userId));
  if (roleIds.length > 0) {
    await tx.insert(userRoles).values(roleIds.map((roleId) => ({ userId, roleId })));
  }
}

/** Role codes for many users at once, so the admin list is one extra query. */
export async function loadRolesForUsers(
  userIds: readonly number[],
  tx: DbOrTx = db,
): Promise<Map<number, string[]>> {
  const byUser = new Map<number, string[]>();
  if (userIds.length === 0) return byUser;

  const rows = await tx
    .select({ userId: userRoles.userId, code: roles.code })
    .from(userRoles)
    .innerJoin(roles, eq(roles.id, userRoles.roleId))
    .where(inArray(userRoles.userId, [...userIds]));

  for (const row of rows) {
    const list = byUser.get(row.userId);
    if (list) list.push(row.code);
    else byUser.set(row.userId, [row.code]);
  }
  return byUser;
}

export async function listRoles(tx: DbOrTx = db) {
  return tx.select().from(roles).orderBy(roles.id);
}

/** How many users hold each role, keyed by role id. */
export async function countUsersPerRole(tx: DbOrTx = db): Promise<Map<number, number>> {
  const rows = await tx
    .select({ roleId: userRoles.roleId, total: count() })
    .from(userRoles)
    .groupBy(userRoles.roleId);
  return new Map(rows.map((row) => [row.roleId, Number(row.total)]));
}

/**
 * Active users holding a role, excluding one user. Used to refuse a change that
 * would leave the system with no administrator who can sign in.
 */
export async function countOtherActiveUsersWithRole(
  roleCode: string,
  exceptUserId: number,
  tx: DbOrTx = db,
): Promise<number> {
  const rows = await tx
    .select({ total: count() })
    .from(userRoles)
    .innerJoin(roles, eq(roles.id, userRoles.roleId))
    .innerJoin(users, eq(users.id, userRoles.userId))
    .where(and(eq(roles.code, roleCode), eq(users.isActive, true), ne(users.id, exceptUserId)));
  return Number(rows[0]?.total ?? 0);
}

/**
 * Revokes every live session a user holds. Access tokens carry the permissions
 * they were minted with, so a demotion or a deactivation only takes effect
 * everywhere once the user has to log in again.
 */
export async function revokeAllSessions(userId: number, tx: DbOrTx = db) {
  await tx
    .update(refreshTokens)
    .set({ revokedAt: sql`CURRENT_TIMESTAMP(3)` })
    .where(and(eq(refreshTokens.userId, userId), isNull(refreshTokens.revokedAt)));
}

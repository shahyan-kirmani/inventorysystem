import type {
  AuthResponse,
  PublicUser,
  RegisterBody,
  RoleCode,
  RoleSummary,
  SetUserRolesBody,
} from '@inventory/shared';
import { ROLES, ROLE_DESCRIPTIONS, ROLE_PERMISSIONS } from '@inventory/shared';
import { db } from '../../db/client';
import { users } from '../../db/schema/index';
import { eq } from 'drizzle-orm';
import { withAudit, type AuditContext } from '../../lib/audit';
import {
  ConflictError,
  InvalidCredentialsError,
  NotFoundError,
  UnauthenticatedError,
  ValidationError,
} from '../../lib/errors';
import { TokenExpiredError } from '../../lib/auth-errors';
import { hashPassword, verifyPassword } from '../../lib/password';
import {
  ACCESS_TOKEN_TTL_SECONDS,
  REFRESH_TOKEN_TTL_SECONDS,
  generateRefreshToken,
  hashRefreshToken,
  newTokenFamilyId,
  signAccessToken,
} from '../../lib/tokens';
import * as repo from './repo';

/** All business rules live here. Routers only parse, call, and map. */

export interface SessionMeta {
  userAgent?: string | null;
  ip?: string | null;
}

export interface SessionResult {
  auth: AuthResponse;
  refreshToken: string;
  refreshTokenMaxAgeSeconds: number;
}

function sqlTimestamp(d: Date): string {
  return d.toISOString().slice(0, 23).replace('T', ' ');
}

async function buildPublicUser(userId: number): Promise<PublicUser> {
  const user = await repo.findUserById(userId);
  if (!user) throw new NotFoundError('User', userId);
  const access = await repo.loadUserAccess(userId);
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    isActive: user.isActive,
    roles: access.roles,
    permissions: access.permissions,
    createdAt: user.createdAt,
  };
}

async function issueSession(userId: number, meta: SessionMeta, familyId?: string): Promise<SessionResult> {
  const user = await buildPublicUser(userId);

  const accessToken = await signAccessToken({
    sub: String(user.id),
    email: user.email,
    roles: user.roles,
    permissions: user.permissions,
  });

  const { token, hash } = generateRefreshToken();
  const expiresAt = sqlTimestamp(new Date(Date.now() + REFRESH_TOKEN_TTL_SECONDS * 1000));

  await repo.insertRefreshToken({
    userId: user.id,
    tokenHash: hash,
    familyId: familyId ?? newTokenFamilyId(),
    expiresAt,
    userAgent: meta.userAgent ?? null,
    ip: meta.ip ?? null,
  });

  return {
    auth: { accessToken, expiresIn: ACCESS_TOKEN_TTL_SECONDS, user },
    refreshToken: token,
    refreshTokenMaxAgeSeconds: REFRESH_TOKEN_TTL_SECONDS,
  };
}

export async function register(
  input: RegisterBody,
  ctx: AuditContext,
): Promise<PublicUser> {
  const existing = await repo.findUserByEmail(input.email);
  if (existing) throw new ConflictError('A user with that email already exists');

  const roleRows = await repo.findRolesByCodes(input.roles);
  if (roleRows.length !== input.roles.length) {
    const found = new Set(roleRows.map((r) => r.code));
    throw new ValidationError('Unknown role', {
      unknown: input.roles.filter((r) => !found.has(r)),
    });
  }

  const passwordHash = await hashPassword(input.password);

  const userId = await db.transaction(async (tx) =>
    withAudit(
      tx,
      {
        entityType: 'user',
        action: 'create',
        entityIdFrom: (id: number) => id,
        afterFrom: (id: number) => ({ id, email: input.email, name: input.name, roles: input.roles }),
        context: ctx,
      },
      async (t) => {
        const id = await repo.insertUser({ email: input.email, name: input.name, passwordHash }, t);
        await repo.assignRoles(id, roleRows.map((r) => r.id), t);
        return id;
      },
    ),
  );

  return buildPublicUser(userId);
}

export async function login(
  email: string,
  password: string,
  meta: SessionMeta,
): Promise<SessionResult> {
  const user = await repo.findUserByEmail(email);
  // Always run a verify so a missing user and a wrong password cost the same.
  const hash = user?.passwordHash ?? '$argon2id$v=19$m=19456,t=2,p=1$AAAAAAAAAAAAAAAAAAAAAA$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
  const ok = await verifyPassword(hash, password);

  if (!user || !ok) throw new InvalidCredentialsError();
  if (!user.isActive) throw new InvalidCredentialsError('This account is disabled');

  await repo.touchLastLogin(user.id);
  return issueSession(user.id, meta);
}

/**
 * Rotating refresh: the presented token is revoked and a successor issued in the
 * same family. Presenting an already-revoked token means it leaked — the whole
 * family is revoked and the client must log in again.
 */
export async function refresh(presentedToken: string, meta: SessionMeta): Promise<SessionResult> {
  if (!presentedToken) throw new UnauthenticatedError('No refresh token supplied');

  const row = await repo.findLiveRefreshToken(hashRefreshToken(presentedToken));
  if (!row) throw new TokenExpiredError('Refresh token is not recognised');

  if (row.revokedAt) {
    await repo.revokeFamily(row.familyId);
    throw new TokenExpiredError('Refresh token was already used; session revoked');
  }

  if (new Date(row.expiresAt.replace(' ', 'T') + 'Z') <= new Date()) {
    throw new TokenExpiredError('Refresh token has expired');
  }

  const user = await repo.findUserById(row.userId);
  if (!user || !user.isActive) throw new UnauthenticatedError('Account is no longer active');

  const session = await issueSession(row.userId, meta, row.familyId);
  await repo.revokeRefreshToken(row.id, null);
  return session;
}

export async function logout(presentedToken: string | undefined): Promise<void> {
  if (!presentedToken) return;
  const row = await repo.findLiveRefreshToken(hashRefreshToken(presentedToken));
  if (row && !row.revokedAt) await repo.revokeFamily(row.familyId);
}

export async function me(userId: number): Promise<PublicUser> {
  return buildPublicUser(userId);
}

/**
 * Refuses a change that would leave nobody able to administer the system.
 *
 * Locking yourself out is unrecoverable without database access, so both the
 * role editor and the active toggle check it.
 */
async function assertNotLastAdmin(userId: number, willHoldAdmin: boolean): Promise<void> {
  if (willHoldAdmin) return;

  const access = await repo.loadUserAccess(userId);
  if (!access.roles.includes(ROLES.ADMIN)) return;

  const others = await repo.countOtherActiveUsersWithRole(ROLES.ADMIN, userId);
  if (others === 0) {
    throw new ValidationError(
      'This is the last active administrator — promote someone else first',
      { userId },
    );
  }
}

export async function setActive(userId: number, isActive: boolean, ctx: AuditContext) {
  const before = await repo.findUserById(userId);
  if (!before) throw new NotFoundError('User', userId);

  if (!isActive) await assertNotLastAdmin(userId, false);

  await db.transaction(async (tx) =>
    withAudit(
      tx,
      {
        entityType: 'user',
        action: 'update',
        entityId: userId,
        before: { isActive: before.isActive },
        after: { isActive },
        context: ctx,
      },
      async (t) => {
        await t.update(users).set({ isActive }).where(eq(users.id, userId));
      },
    ),
  );

  // A disabled account must stop working now, not when its access token expires.
  if (!isActive) await repo.revokeAllSessions(userId);

  return buildPublicUser(userId);
}

/**
 * Replaces a user's roles wholesale. The body is the complete set they should
 * end up with, so the UI never has to compute a diff.
 */
export async function setRoles(
  userId: number,
  input: SetUserRolesBody,
  ctx: AuditContext,
): Promise<PublicUser> {
  const user = await repo.findUserById(userId);
  if (!user) throw new NotFoundError('User', userId);

  const roleRows = await repo.findRolesByCodes(input.roles);
  if (roleRows.length !== input.roles.length) {
    const found = new Set(roleRows.map((r) => r.code));
    throw new ValidationError('Unknown role', {
      unknown: input.roles.filter((role) => !found.has(role)),
    });
  }

  await assertNotLastAdmin(userId, input.roles.includes(ROLES.ADMIN));

  const before = await repo.loadUserAccess(userId);

  await db.transaction(async (tx) =>
    withAudit(
      tx,
      {
        entityType: 'user',
        action: 'update',
        entityId: userId,
        before: { roles: before.roles },
        after: { roles: input.roles },
        context: ctx,
      },
      async (t) => {
        await repo.replaceRoles(userId, roleRows.map((role) => role.id), t);
      },
    ),
  );

  // Existing sessions still carry the old permissions in their access token.
  // Revoking the refresh families forces a fresh login rather than leaving a
  // demoted user with their previous access until the token expires.
  await repo.revokeAllSessions(userId);

  return buildPublicUser(userId);
}

/** The role catalogue: what each role is for and what it can do. */
export async function listRoles(): Promise<RoleSummary[]> {
  const rows = await repo.listRoles();
  const counts = await repo.countUsersPerRole();

  return rows.map((row) => {
    const code = row.code as RoleCode;
    return {
      id: row.id,
      code,
      name: row.name,
      description: ROLE_DESCRIPTIONS[code] ?? row.description ?? '',
      permissions: [...(ROLE_PERMISSIONS[code] ?? [])],
      userCount: counts.get(row.id) ?? 0,
    };
  });
}

import { z } from 'zod';
import { PERMISSIONS, ROLES, type PermissionCode, type RoleCode } from '../permissions';

/**
 * Typed as the union rather than plain strings, so a role or permission read off
 * the wire is directly usable where a RoleCode or PermissionCode is expected.
 */
const permissionCode = z.enum(
  Object.values(PERMISSIONS) as [PermissionCode, ...PermissionCode[]],
);
const roleCode = z.enum(Object.values(ROLES) as [RoleCode, ...RoleCode[]]);

export const passwordSchema = z
  .string()
  .min(12, 'password must be at least 12 characters')
  .max(200);

export const registerBody = z.object({
  email: z.string().email().max(255).toLowerCase(),
  password: passwordSchema,
  name: z.string().trim().min(1).max(120),
  roles: z.array(roleCode).min(1).default([ROLES.WAREHOUSE]),
});
export type RegisterBody = z.infer<typeof registerBody>;

export const loginBody = z.object({
  email: z.string().email().max(255).toLowerCase(),
  password: z.string().min(1).max(200),
});
export type LoginBody = z.infer<typeof loginBody>;

export const publicUser = z.object({
  id: z.number().int(),
  email: z.string().email(),
  name: z.string(),
  isActive: z.boolean(),
  roles: z.array(roleCode),
  permissions: z.array(permissionCode),
  createdAt: z.string(),
});
export type PublicUser = z.infer<typeof publicUser>;

export const authResponse = z.object({
  accessToken: z.string(),
  expiresIn: z.number().int(),
  user: publicUser,
});
export type AuthResponse = z.infer<typeof authResponse>;

export const accessTokenClaims = z.object({
  sub: z.string(),
  email: z.string(),
  roles: z.array(z.string()),
  permissions: z.array(z.string()),
  typ: z.literal('access'),
});
export type AccessTokenClaims = z.infer<typeof accessTokenClaims>;

/* --------------------------------------------------------- administration */

export const setUserRolesBody = z.object({
  /** The complete set the user should end up with, not a delta. */
  roles: z.array(roleCode).min(1, 'a user must keep at least one role'),
});
export type SetUserRolesBody = z.infer<typeof setUserRolesBody>;

/** A user as the admin list shows them: no permissions, but the roles. */
export const adminUserListItem = z.object({
  id: z.number().int(),
  email: z.string().email(),
  name: z.string(),
  isActive: z.boolean(),
  roles: z.array(roleCode),
  lastLoginAt: z.string().nullable(),
  createdAt: z.string(),
});
export type AdminUserListItem = z.infer<typeof adminUserListItem>;

/** The role catalogue, for the assignment screen. */
export const roleSummary = z.object({
  id: z.number().int(),
  code: roleCode,
  name: z.string(),
  description: z.string(),
  permissions: z.array(permissionCode),
  /** How many users currently hold this role. */
  userCount: z.number().int(),
});
export type RoleSummary = z.infer<typeof roleSummary>;

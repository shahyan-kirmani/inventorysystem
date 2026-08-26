/**
 * Permission codes are `<resource>:<action>`. Every endpoint declares one via
 * requirePermission(). Codes are seeded into `permissions` and attached to roles
 * through `role_permissions`.
 *
 * NOTE: CLAUDE.md refers to "the four roles" but does not enumerate them. The four
 * below are the assumed set — adjust ROLES/ROLE_PERMISSIONS if they differ.
 */
export const PERMISSIONS = {
  // platform / admin
  USER_READ: 'user:read',
  USER_WRITE: 'user:write',
  ROLE_MANAGE: 'role:manage',
  AUDIT_READ: 'audit:read',
  JOB_READ: 'job:read',
  JOB_MANAGE: 'job:manage',
  SETTINGS_MANAGE: 'settings:manage',

  // catalog (phase 1)
  CATALOG_READ: 'catalog:read',
  CATALOG_WRITE: 'catalog:write',

  // inventory (phase 2)
  STOCK_READ: 'stock:read',
  STOCK_ADJUST: 'stock:adjust',
  STOCK_TRANSFER: 'stock:transfer',
  STOCK_RECEIVE: 'stock:receive',

  // costing (phase 3)
  COST_READ: 'cost:read',
  COST_WRITE: 'cost:write',

  // purchasing (phase 4)
  PURCHASING_READ: 'purchasing:read',
  PURCHASING_WRITE: 'purchasing:write',

  // platforms & listings (phase 5)
  LISTING_READ: 'listing:read',
  LISTING_WRITE: 'listing:write',

  // orders (phases 6-7)
  ORDER_READ: 'order:read',
  ORDER_WRITE: 'order:write',
  ORDER_DISPATCH: 'order:dispatch',
  ORDER_CANCEL: 'order:cancel',
  ORDER_RETURN: 'order:return',

  // fees & settlement (phases 8-9)
  FEE_READ: 'fee:read',
  FEE_WRITE: 'fee:write',
  SETTLEMENT_READ: 'settlement:read',
  SETTLEMENT_WRITE: 'settlement:write',

  // reporting (phase 10)
  REPORT_READ: 'report:read',
} as const;

export type PermissionCode = (typeof PERMISSIONS)[keyof typeof PERMISSIONS];

export const ALL_PERMISSIONS = Object.values(PERMISSIONS) as PermissionCode[];

export const ROLES = {
  ADMIN: 'admin',
  MANAGER: 'manager',
  WAREHOUSE: 'warehouse',
  FINANCE: 'finance',
} as const;

export type RoleCode = (typeof ROLES)[keyof typeof ROLES];

const P = PERMISSIONS;

/** Admin gets everything, including the admin-only codes nobody else holds. */
export const ROLE_PERMISSIONS: Record<RoleCode, readonly PermissionCode[]> = {
  [ROLES.ADMIN]: ALL_PERMISSIONS,

  [ROLES.MANAGER]: [
    P.USER_READ, P.AUDIT_READ, P.JOB_READ,
    P.CATALOG_READ, P.CATALOG_WRITE,
    P.STOCK_READ, P.STOCK_ADJUST, P.STOCK_TRANSFER, P.STOCK_RECEIVE,
    P.COST_READ, P.COST_WRITE,
    P.PURCHASING_READ, P.PURCHASING_WRITE,
    P.LISTING_READ, P.LISTING_WRITE,
    P.ORDER_READ, P.ORDER_WRITE, P.ORDER_DISPATCH, P.ORDER_CANCEL, P.ORDER_RETURN,
    P.FEE_READ, P.FEE_WRITE,
    P.SETTLEMENT_READ, P.SETTLEMENT_WRITE,
    P.REPORT_READ,
  ],

  [ROLES.WAREHOUSE]: [
    P.CATALOG_READ,
    P.STOCK_READ, P.STOCK_ADJUST, P.STOCK_TRANSFER, P.STOCK_RECEIVE,
    P.PURCHASING_READ,
    P.ORDER_READ, P.ORDER_DISPATCH, P.ORDER_RETURN,
  ],

  [ROLES.FINANCE]: [
    P.CATALOG_READ,
    P.STOCK_READ,
    P.COST_READ, P.COST_WRITE,
    P.PURCHASING_READ,
    P.LISTING_READ,
    P.ORDER_READ,
    P.FEE_READ, P.FEE_WRITE,
    P.SETTLEMENT_READ, P.SETTLEMENT_WRITE,
    P.REPORT_READ,
  ],
};

export const ROLE_DESCRIPTIONS: Record<RoleCode, string> = {
  [ROLES.ADMIN]: 'Full access, including users, roles and system settings.',
  [ROLES.MANAGER]: 'Runs the business day to day. Everything except user and role administration.',
  [ROLES.WAREHOUSE]: 'Receives stock, adjusts, transfers, dispatches and processes returns.',
  [ROLES.FINANCE]: 'Costs, fees, settlements and reporting. Read-only on stock and orders.',
};

import { and, count, desc, eq, like, or, type SQL } from 'drizzle-orm';
import type { AdminUserListItem, AuditLogQuery, JobQuery, Paginated, RoleCode } from '@inventory/shared';
import { db } from '../../db/client';
import { auditLogs, jobs, users } from '../../db/schema/index';
import * as authRepo from '../auth/repo';

function page<T>(data: T[], total: number, q: { page: number; pageSize: number }): Paginated<T> {
  return {
    data,
    meta: {
      page: q.page,
      pageSize: q.pageSize,
      total,
      totalPages: Math.max(1, Math.ceil(total / q.pageSize)),
    },
  };
}

function all(conditions: (SQL | undefined)[]): SQL | undefined {
  const present = conditions.filter((c): c is SQL => c !== undefined);
  return present.length === 0 ? undefined : and(...present);
}

export async function listUsers(q: {
  page: number;
  pageSize: number;
  search?: string;
}): Promise<Paginated<AdminUserListItem>> {
  const where = all([
    q.search ? or(like(users.email, `%${q.search}%`), like(users.name, `%${q.search}%`)) : undefined,
  ]);

  const rows = await db
    .select({
      id: users.id,
      email: users.email,
      name: users.name,
      isActive: users.isActive,
      lastLoginAt: users.lastLoginAt,
      createdAt: users.createdAt,
    })
    .from(users)
    .where(where)
    .orderBy(desc(users.id))
    .limit(q.pageSize)
    .offset((q.page - 1) * q.pageSize);

  // One extra query for the whole page rather than one per user.
  const rolesByUser = await authRepo.loadRolesForUsers(rows.map((row) => row.id));

  const data: AdminUserListItem[] = rows.map((row) => ({
    ...row,
    roles: (rolesByUser.get(row.id) ?? []) as RoleCode[],
  }));

  const totals = await db.select({ value: count() }).from(users).where(where);
  return page(data, totals[0]?.value ?? 0, q);
}

export async function listAuditLogs(q: AuditLogQuery) {
  const where = all([
    q.entityType ? eq(auditLogs.entityType, q.entityType) : undefined,
    q.entityId ? eq(auditLogs.entityId, q.entityId) : undefined,
    q.userId ? eq(auditLogs.userId, q.userId) : undefined,
    q.action ? eq(auditLogs.action, q.action) : undefined,
  ]);

  const rows = await db
    .select()
    .from(auditLogs)
    .where(where)
    .orderBy(desc(auditLogs.id))
    .limit(q.pageSize)
    .offset((q.page - 1) * q.pageSize);

  const totals = await db.select({ value: count() }).from(auditLogs).where(where);
  return page(rows, totals[0]?.value ?? 0, q);
}

export async function listJobs(q: JobQuery) {
  const where = all([
    q.status ? eq(jobs.status, q.status) : undefined,
    q.type ? eq(jobs.type, q.type) : undefined,
  ]);

  const rows = await db
    .select()
    .from(jobs)
    .where(where)
    .orderBy(desc(jobs.id))
    .limit(q.pageSize)
    .offset((q.page - 1) * q.pageSize);

  const totals = await db.select({ value: count() }).from(jobs).where(where);
  return page(rows, totals[0]?.value ?? 0, q);
}

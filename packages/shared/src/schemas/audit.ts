import { z } from 'zod';
import { paginationQuery } from './common';

export const auditAction = z.enum(['create', 'update', 'delete', 'archive', 'restore', 'execute']);
export type AuditAction = z.infer<typeof auditAction>;

export const auditLog = z.object({
  id: z.number().int(),
  entityType: z.string(),
  entityId: z.string().nullable(),
  action: auditAction,
  userId: z.number().int().nullable(),
  requestId: z.string().nullable(),
  before: z.unknown().nullable(),
  after: z.unknown().nullable(),
  createdAt: z.string(),
});
export type AuditLog = z.infer<typeof auditLog>;

export const auditLogQuery = paginationQuery.extend({
  entityType: z.string().optional(),
  entityId: z.string().optional(),
  userId: z.coerce.number().int().optional(),
  action: auditAction.optional(),
});
export type AuditLogQuery = z.infer<typeof auditLogQuery>;

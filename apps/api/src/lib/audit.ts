import type { AuditAction } from '@inventory/shared';
import { auditLogs } from '../db/schema/index';
import { db, type DbOrTx } from '../db/client';

export interface AuditContext {
  userId?: number | null;
  requestId?: string | null;
  ip?: string | null;
}

export interface AuditSpec<T> {
  entityType: string;
  action: AuditAction;
  /** Known up front for updates; derived from the result for creates. */
  entityId?: string | number | null;
  entityIdFrom?: (result: T) => string | number | null | undefined;
  before?: unknown;
  after?: unknown;
  afterFrom?: (result: T) => unknown;
  context: AuditContext;
}

/**
 * Hard rule 6: every mutation writes an audit_logs row through this wrapper —
 * never ad-hoc inside a handler.
 *
 * Pass the same `tx` the mutation runs in so the audit row commits or rolls back
 * with it. A mutation that succeeded but left no audit trail is a bug.
 */
export async function withAudit<T, TTx extends DbOrTx = DbOrTx>(
  tx: TTx,
  spec: AuditSpec<T>,
  fn: (tx: TTx) => Promise<T>,
): Promise<T> {
  const result = await fn(tx);

  const entityId =
    spec.entityIdFrom?.(result) ?? spec.entityId ?? null;
  const after = spec.afterFrom ? spec.afterFrom(result) : spec.after;

  await tx.insert(auditLogs).values({
    entityType: spec.entityType,
    entityId: entityId === null || entityId === undefined ? null : String(entityId),
    action: spec.action,
    userId: spec.context.userId ?? null,
    requestId: spec.context.requestId ?? null,
    ip: spec.context.ip ?? null,
    before: spec.before === undefined ? null : (spec.before as object),
    after: after === undefined ? null : (after as object),
  });

  return result;
}

/** For audit rows written outside a mutation (login, logout, failed access). */
export async function auditEvent(
  spec: Omit<AuditSpec<never>, 'entityIdFrom' | 'afterFrom'>,
  tx: DbOrTx = db,
): Promise<void> {
  await tx.insert(auditLogs).values({
    entityType: spec.entityType,
    entityId: spec.entityId === null || spec.entityId === undefined ? null : String(spec.entityId),
    action: spec.action,
    userId: spec.context.userId ?? null,
    requestId: spec.context.requestId ?? null,
    ip: spec.context.ip ?? null,
    before: (spec.before ?? null) as object,
    after: (spec.after ?? null) as object,
  });
}

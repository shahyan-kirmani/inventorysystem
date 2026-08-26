import {
  index,
  int,
  json,
  mysqlEnum,
  mysqlTable,
  smallint,
  text,
  timestamp,
  uniqueIndex,
  varchar,
} from 'drizzle-orm/mysql-core';
import { sql } from 'drizzle-orm';
import { createdAt } from './columns';
import { users } from './auth';

/** Hard rule 6: every mutation writes one of these, via withAudit(). */
export const auditLogs = mysqlTable(
  'audit_logs',
  {
    id: int('id').autoincrement().primaryKey(),
    entityType: varchar('entity_type', { length: 80 }).notNull(),
    entityId: varchar('entity_id', { length: 64 }),
    action: mysqlEnum('action', ['create', 'update', 'delete', 'archive', 'restore', 'execute'])
      .notNull(),
    userId: int('user_id').references(() => users.id, { onDelete: 'restrict' }),
    requestId: varchar('request_id', { length: 64 }),
    ip: varchar('ip', { length: 45 }),
    before: json('before'),
    after: json('after'),
    createdAt: createdAt(),
  },
  (t) => [
    index('audit_logs_entity_idx').on(t.entityType, t.entityId),
    index('audit_logs_user_idx').on(t.userId),
    index('audit_logs_created_idx').on(t.createdAt),
  ],
);

/**
 * Hard rule 5: every mutating endpoint takes an Idempotency-Key and short-circuits
 * on replay. A row is claimed as `in_progress` first, so two parallel replays cannot
 * both execute; the winner writes the response and the loser reads it back.
 */
export const idempotencyKeys = mysqlTable(
  'idempotency_keys',
  {
    id: int('id').autoincrement().primaryKey(),
    idempotencyKey: varchar('idempotency_key', { length: 255 }).notNull(),
    userId: int('user_id').references(() => users.id, { onDelete: 'restrict' }),
    method: varchar('method', { length: 10 }).notNull(),
    path: varchar('path', { length: 255 }).notNull(),
    requestHash: varchar('request_hash', { length: 64 }).notNull(),
    status: mysqlEnum('status', ['in_progress', 'completed', 'failed'])
      .notNull()
      .default('in_progress'),
    responseStatus: smallint('response_status'),
    responseBody: json('response_body'),
    lockedAt: timestamp('locked_at', { mode: 'string', fsp: 3 }),
    completedAt: timestamp('completed_at', { mode: 'string', fsp: 3 }),
    expiresAt: timestamp('expires_at', { mode: 'string', fsp: 3 }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('idempotency_keys_scope_uq').on(t.idempotencyKey, t.method, t.path),
    index('idempotency_keys_expires_idx').on(t.expiresAt),
  ],
);

/**
 * The in-process job runner polls this table with SELECT ... FOR UPDATE SKIP LOCKED.
 * Job *definitions* live in src/jobs/definitions — the runner knows nothing about
 * them beyond the registry, so BullMQ can replace the runner without touching them.
 */
export const jobs = mysqlTable(
  'jobs',
  {
    id: int('id').autoincrement().primaryKey(),
    type: varchar('type', { length: 80 }).notNull(),
    payload: json('payload'),
    status: mysqlEnum('status', ['queued', 'running', 'done', 'failed'])
      .notNull()
      .default('queued'),
    priority: smallint('priority').notNull().default(0),
    attempts: int('attempts').notNull().default(0),
    maxAttempts: int('max_attempts').notNull().default(3),
    lastError: text('last_error'),
    dedupeKey: varchar('dedupe_key', { length: 255 }),
    runAfter: timestamp('run_after', { mode: 'string', fsp: 3 })
      .notNull()
      .default(sql`CURRENT_TIMESTAMP(3)`),
    startedAt: timestamp('started_at', { mode: 'string', fsp: 3 }),
    finishedAt: timestamp('finished_at', { mode: 'string', fsp: 3 }),
    createdAt: createdAt(),
  },
  (t) => [
    index('jobs_claim_idx').on(t.status, t.runAfter, t.priority),
    uniqueIndex('jobs_dedupe_uq').on(t.dedupeKey),
  ],
);

import { createHash } from 'node:crypto';
import { and, eq, lt } from 'drizzle-orm';
import { ERROR_CODES } from '@inventory/shared';
import { db } from '../db/client';
import { idempotencyKeys } from '../db/schema/index';
import { env } from '../config/env';
import { AppError } from './errors';

export class IdempotencyKeyRequiredError extends AppError {
  constructor() {
    super(
      ERROR_CODES.IDEMPOTENCY_KEY_REQUIRED,
      'This endpoint requires an Idempotency-Key header',
    );
  }
}

export class IdempotencyKeyReusedError extends AppError {
  constructor() {
    super(
      ERROR_CODES.IDEMPOTENCY_KEY_REUSED,
      'This Idempotency-Key was already used with a different request body',
    );
  }
}

export class IdempotencyInProgressError extends AppError {
  constructor() {
    super(
      ERROR_CODES.IDEMPOTENCY_IN_PROGRESS,
      'A request with this Idempotency-Key is still in progress',
    );
  }
}

export function hashRequest(body: unknown): string {
  return createHash('sha256').update(JSON.stringify(body ?? null)).digest('hex');
}

export interface ClaimScope {
  key: string;
  method: string;
  path: string;
  userId: number | null;
  requestHash: string;
}

export type ClaimResult =
  | { kind: 'claimed'; id: number }
  | { kind: 'replay'; status: number; body: unknown };

/**
 * Hard rule 5. Claims the key by inserting an `in_progress` row; the unique index on
 * (key, method, path) makes that atomic, so two parallel replays cannot both execute.
 *
 * - fresh key            → 'claimed', caller executes
 * - completed key, same body → 'replay', caller returns the stored response
 * - completed key, different body → 409 key reused
 * - in-progress key      → 409 in progress (the client retries)
 * - previously failed    → re-claimed so the caller can retry
 */
export async function claim(scope: ClaimScope): Promise<ClaimResult> {
  const expiresAt = new Date(Date.now() + env.IDEMPOTENCY_TTL_HOURS * 3600_000);

  try {
    const [res] = await db.insert(idempotencyKeys).values({
      idempotencyKey: scope.key,
      userId: scope.userId,
      method: scope.method,
      path: scope.path,
      requestHash: scope.requestHash,
      status: 'in_progress',
      lockedAt: nowSql(),
      expiresAt: toSql(expiresAt),
    });
    return { kind: 'claimed', id: res.insertId };
  } catch (err) {
    if (!isDuplicateKey(err)) throw err;
  }

  const existing = await db.query.idempotencyKeys.findFirst({
    where: and(
      eq(idempotencyKeys.idempotencyKey, scope.key),
      eq(idempotencyKeys.method, scope.method),
      eq(idempotencyKeys.path, scope.path),
    ),
  });

  if (!existing) throw new IdempotencyInProgressError();

  if (existing.requestHash !== scope.requestHash) throw new IdempotencyKeyReusedError();

  if (existing.status === 'completed') {
    return {
      kind: 'replay',
      status: existing.responseStatus ?? 200,
      body: existing.responseBody,
    };
  }

  if (existing.status === 'failed') {
    // A failed attempt may be retried with the same key.
    await db
      .update(idempotencyKeys)
      .set({ status: 'in_progress', lockedAt: nowSql(), completedAt: null })
      .where(eq(idempotencyKeys.id, existing.id));
    return { kind: 'claimed', id: existing.id };
  }

  throw new IdempotencyInProgressError();
}

export async function complete(id: number, status: number, body: unknown): Promise<void> {
  await db
    .update(idempotencyKeys)
    .set({
      status: 'completed',
      responseStatus: status,
      responseBody: (body ?? null) as object,
      completedAt: nowSql(),
    })
    .where(eq(idempotencyKeys.id, id));
}

export async function fail(id: number): Promise<void> {
  await db
    .update(idempotencyKeys)
    .set({ status: 'failed', completedAt: nowSql() })
    .where(eq(idempotencyKeys.id, id));
}

export async function purgeExpired(): Promise<number> {
  const [res] = await db
    .delete(idempotencyKeys)
    .where(lt(idempotencyKeys.expiresAt, nowSql()));
  return res.affectedRows;
}

function nowSql(): string {
  return toSql(new Date());
}

function toSql(d: Date): string {
  return d.toISOString().slice(0, 23).replace('T', ' ');
}

function isDuplicateKey(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { code?: string }).code === 'ER_DUP_ENTRY';
}

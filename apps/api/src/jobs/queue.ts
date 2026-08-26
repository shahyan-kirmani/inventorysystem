import { sql } from 'drizzle-orm';
import { db, type DbOrTx } from '../db/client';
import { jobs } from '../db/schema/index';
import { jobRegistry } from './definitions/index';

export interface EnqueueOptions {
  runAfter?: Date;
  priority?: number;
  maxAttempts?: number;
  /** Set to make the job unique — a second enqueue with the same key is a no-op. */
  dedupeKey?: string;
}

/**
 * The only way to schedule work. Callers name a job type and a payload; they never
 * touch the runner. Pass a transaction to enqueue atomically with a mutation.
 */
export async function enqueue(
  type: string,
  payload: unknown = {},
  options: EnqueueOptions = {},
  tx: DbOrTx = db,
): Promise<number | null> {
  const definition = jobRegistry.get(type);
  if (!definition) throw new Error(`Unknown job type: ${type}`);
  definition.parse(payload);

  try {
    const [res] = await tx.insert(jobs).values({
      type,
      payload: payload as object,
      priority: options.priority ?? 0,
      maxAttempts: options.maxAttempts ?? definition.maxAttempts ?? 3,
      dedupeKey: options.dedupeKey ?? null,
      runAfter: options.runAfter
        ? options.runAfter.toISOString().slice(0, 23).replace('T', ' ')
        : sql`CURRENT_TIMESTAMP(3)`,
    });
    return res.insertId;
  } catch (err) {
    if ((err as { code?: string }).code === 'ER_DUP_ENTRY') return null;
    throw err;
  }
}

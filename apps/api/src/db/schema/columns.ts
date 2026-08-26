import { decimal, int, timestamp } from 'drizzle-orm/mysql-core';
import { sql } from 'drizzle-orm';

/**
 * Hard rule 1: money is DECIMAL(18,4) in MySQL and decimal.js in TypeScript.
 * Drizzle maps DECIMAL to a JS string, and the pool sets decimalNumbers: false,
 * so money never arrives as a JS number.
 */
export const money = (name: string) => decimal(name, { precision: 18, scale: 4 });

/** Quantities are always INT. */
export const qty = (name: string) => int(name);

/** All timestamps are stored UTC. */
export const createdAt = () =>
  timestamp('created_at', { mode: 'string', fsp: 3 })
    .notNull()
    .default(sql`CURRENT_TIMESTAMP(3)`);

/**
 * No fsp here on purpose: MySQL rejects `ON UPDATE CURRENT_TIMESTAMP` unless its
 * precision matches the column's, and drizzle-kit emits the clause without one.
 * Second precision is plenty — audit_logs is the record that needs milliseconds.
 */
export const updatedAt = () =>
  timestamp('updated_at', { mode: 'string' })
    .notNull()
    .default(sql`CURRENT_TIMESTAMP`)
    .onUpdateNow();

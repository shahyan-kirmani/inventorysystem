import mysql from 'mysql2/promise';
import { drizzle, type MySql2Database } from 'drizzle-orm/mysql2';
import { env } from '../config/env';
import * as schema from './schema/index';

export const pool = mysql.createPool({
  uri: env.activeDatabaseUrl,
  connectionLimit: env.isTest ? 20 : 15,
  waitForConnections: true,
  timezone: 'Z',
  // DECIMAL and BIGINT come back as strings so money never touches a JS number.
  decimalNumbers: false,
  supportBigNumbers: true,
  bigNumberStrings: true,
  multipleStatements: false,
});

/**
 * Hard requirement: timestamps are stored UTC (CLAUDE.md, "Conventions").
 * mysql2's `timezone` option only affects how JS Dates are converted — it does
 * nothing for server-side CURRENT_TIMESTAMP(). Without this the job runner
 * compares a UTC `run_after` against a local-time NOW() and fires early, and
 * every DEFAULT CURRENT_TIMESTAMP column drifts by the host's UTC offset.
 */
pool.on('connection', (connection) => {
  connection.query("SET time_zone = '+00:00'");
});

export const db = drizzle(pool, { schema, mode: 'default' });

export type Database = typeof db;
/** A transaction handle. Services take this so every write can be composed. */
export type Tx = Parameters<Parameters<MySql2Database<typeof schema>['transaction']>[0]>[0];
/** Either the pool-backed db or an open transaction. */
export type DbOrTx = Database | Tx;

export async function closeDb(): Promise<void> {
  await pool.end();
}

import '../src/config/load-env';
import { fileURLToPath } from 'node:url';
import mysql from 'mysql2/promise';
import { drizzle } from 'drizzle-orm/mysql2';
import { migrate } from 'drizzle-orm/mysql2/migrator';

/**
 * Runs migrations against TEST_DATABASE_URL once for the whole suite.
 * No Testcontainers — the inventory_test database already exists locally.
 */
export default async function setup(): Promise<void> {
  process.env.NODE_ENV = 'test';
  const url = process.env.TEST_DATABASE_URL;
  if (!url) throw new Error('TEST_DATABASE_URL is not set');
  if (!/inventory_test/.test(url)) {
    throw new Error(`Refusing to run tests against ${url} — the URL must name inventory_test`);
  }

  const pool = mysql.createPool({ uri: url, connectionLimit: 2, multipleStatements: true });
  pool.on('connection', (connection) => connection.query("SET time_zone = '+00:00'"));
  const db = drizzle(pool);
  const migrationsFolder = fileURLToPath(new URL('../drizzle', import.meta.url));
  await migrate(db, { migrationsFolder });
  await pool.end();
}

import { closeDb, pool } from './client';
import { env } from '../config/env';
import { ALL_TABLES } from './tables';

if (env.NODE_ENV === 'production') {
  throw new Error('Refusing to reset a production database');
}

console.log('Truncating all tables...');

// One connection for the whole wipe: FOREIGN_KEY_CHECKS is session-scoped, so
// issuing it through the pool would not necessarily apply to the connection the
// TRUNCATEs run on.
const connection = await pool.getConnection();
try {
  await connection.query('SET FOREIGN_KEY_CHECKS = 0');
  for (const table of ALL_TABLES) {
    await connection.query(`TRUNCATE TABLE \`${table}\``);
  }
} finally {
  await connection.query('SET FOREIGN_KEY_CHECKS = 1').catch(() => {});
  connection.release();
}

console.log(`Truncated ${ALL_TABLES.length} tables. Run pnpm db:seed next.`);
await closeDb();

import { afterAll, beforeEach } from 'vitest';
import { closeDb, db, pool } from '../src/db/client';
import { ALL_TABLES } from '../src/db/tables';
import { seedRbac } from '../src/db/seed-fns';

/**
 * Every test starts from an empty database with RBAC re-seeded.
 *
 * The whole wipe runs on ONE connection taken from the pool. `SET
 * FOREIGN_KEY_CHECKS = 0` is session-scoped, so issuing it through the pool and
 * then issuing the TRUNCATEs separately can land them on different connections —
 * the flag applies to a session that never truncates anything, and the truncates
 * fail against a session that still has checks on. That failure surfaces as data
 * surviving into the next test rather than as an obvious error.
 *
 * Truncating single-fork is also why this is safe: no other worker is using the
 * database at the same time.
 */
beforeEach(async () => {
  const connection = await pool.getConnection();
  try {
    await connection.query('SET FOREIGN_KEY_CHECKS = 0');
    for (const table of ALL_TABLES) {
      await connection.query(`TRUNCATE TABLE \`${table}\``);
    }
  } finally {
    // Restore before returning it, or the next borrower inherits the flag.
    await connection.query('SET FOREIGN_KEY_CHECKS = 1').catch(() => {});
    connection.release();
  }

  await seedRbac(db);
});

afterAll(async () => {
  await closeDb();
});

import { getTableName, is } from 'drizzle-orm';
import { MySqlTable } from 'drizzle-orm/mysql-core';
import * as schema from './schema/index';

/**
 * Every table in the schema, derived rather than hand-listed so a new table is
 * automatically truncated between tests instead of silently leaking rows.
 * The module also exports column helpers and relations, hence the `is()` filter.
 */
const exported: unknown[] = Object.values(schema);

export const ALL_TABLES: string[] = exported
  .filter((value): value is MySqlTable => is(value, MySqlTable))
  .map((table) => getTableName(table));

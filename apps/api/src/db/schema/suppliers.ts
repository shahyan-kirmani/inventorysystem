import {
  boolean,
  index,
  int,
  mysqlTable,
  timestamp,
  uniqueIndex,
  varchar,
} from 'drizzle-orm/mysql-core';
import { createdAt, updatedAt } from './columns';

/**
 * Minimal supplier record, introduced in phase 3 because variant costs are
 * effective-dated PER SUPPLIER — the same variant can cost different amounts
 * from different sources.
 *
 * Phase 4 (purchasing) extends this file with supplier_variants, purchase_orders
 * and goods receipts; the columns here are only what costing needs.
 */
export const suppliers = mysqlTable(
  'suppliers',
  {
    id: int('id').autoincrement().primaryKey(),
    code: varchar('code', { length: 32 }).notNull(),
    name: varchar('name', { length: 200 }).notNull(),
    /** Supplier prices are quoted in this currency; conversion arrives with purchasing. */
    currency: varchar('currency', { length: 3 }).notNull().default('GBP'),
    contactName: varchar('contact_name', { length: 160 }),
    contactEmail: varchar('contact_email', { length: 255 }),
    website: varchar('website', { length: 500 }),
    /** Working days from order to arrival; feeds phase 10's reorder maths. */
    leadTimeDays: int('lead_time_days'),
    notes: varchar('notes', { length: 2000 }),
    isArchived: boolean('is_archived').notNull().default(false),
    archivedAt: timestamp('archived_at', { mode: 'string', fsp: 3 }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('suppliers_code_uq').on(t.code),
    index('suppliers_archived_idx').on(t.isArchived),
  ],
);

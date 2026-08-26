import { fileURLToPath } from 'node:url';
import { migrate } from 'drizzle-orm/mysql2/migrator';
import { db, closeDb } from './client';
import { env } from '../config/env';

const target = env.isTest ? 'inventory_test' : 'inventory';
console.log(`Applying migrations to ${target}...`);
const migrationsFolder = fileURLToPath(new URL('../../drizzle', import.meta.url));
await migrate(db, { migrationsFolder });
console.log('Migrations applied.');
await closeDb();

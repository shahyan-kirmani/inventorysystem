import { closeDb, db } from './client';
import { seedRbac, seedAdminUser } from './seed-fns';

console.log('Seeding roles and permissions...');
await seedRbac(db);

const admin = await seedAdminUser(db);
if (admin.created) {
  console.log(`Created admin user ${admin.email} with password: ${admin.password}`);
  console.log('Change this password before deploying anywhere.');
} else {
  console.log(`Admin user ${admin.email} already exists, left untouched.`);
}

await closeDb();

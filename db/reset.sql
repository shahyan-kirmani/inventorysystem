-- Wipe development data and start clean: mysql -u root -p < db/reset.sql
-- Then re-run: pnpm db:migrate && pnpm db:seed
DROP DATABASE IF EXISTS inventory;
CREATE DATABASE inventory
  CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci;
GRANT ALL PRIVILEGES ON inventory.* TO 'inv'@'localhost';
FLUSH PRIVILEGES;

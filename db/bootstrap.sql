-- Run once: mysql -u root -p < db/bootstrap.sql
CREATE DATABASE IF NOT EXISTS inventory
  CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci;

CREATE DATABASE IF NOT EXISTS inventory_test
  CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci;

CREATE USER IF NOT EXISTS 'inv'@'localhost' IDENTIFIED BY 'inv_dev_pw';

GRANT ALL PRIVILEGES ON inventory.*      TO 'inv'@'localhost';
GRANT ALL PRIVILEGES ON inventory_test.* TO 'inv'@'localhost';

FLUSH PRIVILEGES;

SELECT @@transaction_isolation AS isolation, @@character_set_server AS charset;

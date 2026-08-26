# Setup without Docker

Install MySQL directly on your machine, skip Redis until you actually need it, and give tests their own database. Nothing else about the project changes.

---

## 1. Install MySQL

Version 8.4 LTS is preferred; 8.0 works fine too. Anything older than 8.0 will not — the schema uses `utf8mb4_0900_ai_ci` and modern JSON handling.

### Windows

1. Download **MySQL Installer for Windows** from https://dev.mysql.com/downloads/installer/
2. Choose the **Server only** setup type (you don't need Workbench, but it's a handy GUI if you want it).
3. Pick **Use Strong Password Encryption**, set a root password, and write it down.
4. Leave it configured as a **Windows Service** set to start automatically.
5. Tick **Add to PATH** if offered, or add `C:\Program Files\MySQL\MySQL Server 8.4\bin` to your PATH manually.

Verify in a new terminal:

```powershell
mysql --version
mysql -u root -p
```

### macOS

```bash
brew install mysql@8.4
brew services start mysql@8.4
echo 'export PATH="/opt/homebrew/opt/mysql@8.4/bin:$PATH"' >> ~/.zshrc
source ~/.zshrc
mysql --version
```

Homebrew's MySQL starts with an empty root password. Set one:

```bash
mysql_secure_installation
```

### Ubuntu / Debian / WSL

Ubuntu's default repository ships MySQL 8.0, which is fine:

```bash
sudo apt update
sudo apt install mysql-server
sudo systemctl enable --now mysql
sudo mysql_secure_installation
mysql --version
```

For 8.4 LTS specifically, add MySQL's official APT repository first — see https://dev.mysql.com/downloads/repo/apt/

On WSL, `systemctl` may not work depending on your setup. Use `sudo service mysql start` instead, and remember it doesn't survive a WSL restart — add it to your shell profile or start it manually.

---

## 2. Create the databases and user

Log in as root and run this once. Note there are **two** databases — the second one is for tests, and it exists so a test run can never wipe your development data.

```sql
CREATE DATABASE inventory
  CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci;

CREATE DATABASE inventory_test
  CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci;

CREATE USER 'inv'@'localhost' IDENTIFIED BY 'inv_dev_pw';

GRANT ALL PRIVILEGES ON inventory.*      TO 'inv'@'localhost';
GRANT ALL PRIVILEGES ON inventory_test.* TO 'inv'@'localhost';

FLUSH PRIVILEGES;
```

Save it as `db/bootstrap.sql` and run:

```bash
mysql -u root -p < db/bootstrap.sql
```

Confirm it worked:

```bash
mysql -u inv -pinv_dev_pw -e "SHOW DATABASES;"
```

---

## 3. Set the two server settings that matter

The project needs `READ COMMITTED` isolation — it produces far fewer gap locks than MySQL's default `REPEATABLE READ` on a high-write ledger, which matters because every stock movement takes row locks.

Find your config file:

- **Windows**: `C:\ProgramData\MySQL\MySQL Server 8.4\my.ini`
- **macOS (Homebrew)**: `/opt/homebrew/etc/my.cnf`
- **Ubuntu**: `/etc/mysql/mysql.conf.d/mysqld.cnf`

Add under `[mysqld]`:

```ini
[mysqld]
transaction-isolation = READ-COMMITTED
character-set-server  = utf8mb4
collation-server      = utf8mb4_0900_ai_ci
```

Restart MySQL:

```bash
# Windows (as Administrator)
net stop MySQL84 && net start MySQL84

# macOS
brew services restart mysql@8.4

# Ubuntu
sudo systemctl restart mysql      # or: sudo service mysql restart
```

Verify:

```sql
SELECT @@transaction_isolation, @@character_set_server;
```

You should see `READ-COMMITTED` and `utf8mb4`.

---

## 4. Redis — skip it for now

Redis exists in the original plan for BullMQ background jobs: CSV imports, low-stock notifications, marketplace polling. You don't need any of that until Phase 10, so **build Phases 0 through 9 with no Redis at all.**

Instead, use an in-process job runner backed by a database table:

```
jobs (id, type, payload JSON, status ENUM('queued','running','done','failed'),
      attempts, last_error, run_after, created_at, finished_at)
```

A `setInterval` worker inside the API process polls for queued jobs with `SELECT … FOR UPDATE SKIP LOCKED`, marks them running, and executes them. `SKIP LOCKED` means it stays correct even if you later run two API processes. This handles CSV imports and scheduled alerts perfectly well for a single-server deployment.

When you genuinely need Redis later:

- **macOS**: `brew install redis && brew services start redis`
- **Ubuntu / WSL**: `sudo apt install redis-server`
- **Windows**: no official native build — use WSL, or Memurai (a Redis-compatible Windows service) from https://www.memurai.com

The switch from the in-process runner to BullMQ is a contained change if you keep job *definitions* separate from the job *runner* from the start. Tell Claude Code that when you build Phase 0.

---

## 5. Tests without Testcontainers

Testcontainers spins up a throwaway MySQL in Docker, so it's out. The replacement is the `inventory_test` database you already created.

Vitest setup:

- A global setup file that runs migrations against `TEST_DATABASE_URL` once before the suite.
- A `beforeEach` that truncates every table:

```ts
await db.execute(sql`SET FOREIGN_KEY_CHECKS = 0`);
for (const t of ALL_TABLES) await db.execute(sql`TRUNCATE TABLE ${sql.identifier(t)}`);
await db.execute(sql`SET FOREIGN_KEY_CHECKS = 1`);
```

- **Run tests in a single fork.** Parallel Vitest workers sharing one database will truncate each other's data mid-test and you'll chase phantom failures for hours:

```ts
// vitest.config.ts
export default defineConfig({
  test: {
    pool: 'forks',
    poolOptions: { forks: { singleFork: true } },
    globalSetup: './test/global-setup.ts',
    setupFiles: ['./test/setup.ts'],
  },
});
```

One important exception: the **concurrency tests must still fire genuinely parallel requests** with `Promise.all` inside a single test. Single-fork limits Vitest workers, not concurrent queries within a test. That test is the one that proves your row locking works, so don't let it get watered down.

If the suite gets slow enough that you want parallelism back, create `inventory_test_1`, `inventory_test_2` and so on, and pick the database by `process.env.VITEST_WORKER_ID`.

---

## 6. Your .env

```env
DATABASE_URL=mysql://inv:inv_dev_pw@localhost:3306/inventory
TEST_DATABASE_URL=mysql://inv:inv_dev_pw@localhost:3306/inventory_test

# REDIS_URL=redis://localhost:6379   # not needed until Phase 10
JOB_POLL_INTERVAL_MS=5000
```

---

## 7. Revised startup

```bash
mkdir inventory && cd inventory
# unpack the starter kit here
cp .env.example .env
mysql -u root -p < db/bootstrap.sql
git init && git add -A && git commit -m "chore: scaffold"
claude
```

No `docker compose up`. Delete `docker-compose.yml` from the kit — it's no longer used.

---

## What you give up

**Environment drift.** Docker guarantees your machine and your server run identical MySQL. Without it, you might develop on 8.0 and deploy on 8.4 and hit a difference. Pin the version you deploy to and check `SELECT VERSION()` matches.

**One-command reset.** `docker compose down -v` wipes everything instantly. Your equivalent:

```sql
DROP DATABASE inventory; CREATE DATABASE inventory
  CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci;
```

Keep that in `db/reset.sql` and add `pnpm db:reset` to your scripts. You will use it more than you expect during Phase 2.

**Onboarding a second developer** goes from one command to this whole page. Worth revisiting if the project ever gets a teammate.

Neither is a real problem for a solo build. Native MySQL is faster on Windows and macOS anyway, since there's no VM layer in between.

# This machine's local setup

Written when Phase 0 was built. Records how MySQL was actually installed here,
which differs from the generic instructions in `SETUP-NO-DOCKER.md`.

## MySQL 8.4.9 — standalone process, not a Windows service

Installed with `winget install Oracle.MySQL`. The winget package ships only the
binaries; it does not initialise a data directory or register a service, and
registering one requires administrator rights that were not available. So MySQL
runs as a **normal background process owned by your user**.

| | |
|---|---|
| Binaries | `C:\Program Files\MySQL\MySQL Server 8.4\bin` |
| Config | `C:\Users\HP\mysql84\my.ini` |
| Data | `C:\Users\HP\mysql84\data` |
| Error log | `C:\Users\HP\mysql84\error.log` |
| Bound to | `127.0.0.1:3306` |

**It does not survive a reboot.** After each restart:

```powershell
powershell -ExecutionPolicy Bypass -File scripts\start-mysql.ps1
```

To make it a real auto-starting service instead, open an **elevated** PowerShell
and run `scripts\install-mysql-service.ps1` once. After that use
`net start MySQL84` / `net stop MySQL84` and ignore the script above.

## Server settings

`my.ini` already sets what the project requires. Verified:

```
version 8.4.9 | transaction_isolation READ-COMMITTED | character_set_server utf8mb4
```

Every application connection also runs `SET time_zone = '+00:00'`
(`apps/api/src/db/client.ts`). This is not optional: the host is UTC+5, and
without it MySQL's `CURRENT_TIMESTAMP()` would sit five hours ahead of the UTC
values the application writes — job scheduling fires early and every
`DEFAULT CURRENT_TIMESTAMP` column drifts.

## Credentials

| Account | Password | Used for |
|---|---|---|
| `root@localhost` | `Root_Dev_2026!` | `db/bootstrap.sql`, `db/reset.sql` |
| `inv@localhost` | `inv_dev_pw` | the application (in `.env`) |
| `admin@example.com` | `ChangeMe_Admin_2026!` | seeded app login |

All three are development-only. Change them before this touches a real machine.

## Databases

`inventory` (development) and `inventory_test` (Vitest), both
`utf8mb4 / utf8mb4_0900_ai_ci`, created by `db/bootstrap.sql`.

## Everyday commands

```powershell
powershell -File scripts\start-mysql.ps1   # once per reboot
pnpm dev                                   # api :3001 + web :5173
pnpm typecheck                             # all three packages
pnpm test                                  # vitest against inventory_test
pnpm db:migrate
pnpm db:seed                               # roles, permissions, admin user
pnpm db:seed:demo                          # a complete worked example
```

`pnpm test` takes **over ten minutes** — it truncates every table before each
test, and there are 30+ tables. Two things follow:

- run it and let it finish; do not start a second one alongside it
- do not edit source while it runs, or the results mix old and new code

Both failure modes look like application bugs (mysterious "user not found"
errors, rows surviving a truncation) and are not.

## Backups

```powershell
$env:MYSQL_PWD = "Root_Dev_2026!"
powershell -File scripts/backup.ps1

# Then prove it restores - into a throwaway database, never over `inventory`:
powershell -File scripts/restore.ps1 -File backups/inventory-<stamp>.sql
```

`restore.ps1` counts the key tables and runs the ledger-versus-stock check, so a
restore that silently lost rows is caught.

Full wipe of development data:

```powershell
$env:MYSQL_PWD='Root_Dev_2026!'
Get-Content db\reset.sql -Raw | & "C:\Program Files\MySQL\MySQL Server 8.4\bin\mysql.exe" -u root
pnpm db:migrate; pnpm db:seed
```

`mysql.exe` is not on your PATH. Either call it by full path as above, or add
`C:\Program Files\MySQL\MySQL Server 8.4\bin` to PATH.

# Deployment

Single-server deployment: one Node process for the API, static files for the
web app, and a MySQL instance. No Redis — the in-process job runner handles
background work, and it stays correct with several API processes because it
claims jobs with `SELECT … FOR UPDATE SKIP LOCKED`.

---

## 1. What runs where

| Component | What it is | Notes |
|---|---|---|
| API | `node apps/api/dist/index.js` | Bundled by esbuild; needs `node_modules` for native deps |
| Web | Static files in `apps/web/dist` | Serve from nginx, Caddy or any CDN |
| Database | MySQL 8.4 | `READ-COMMITTED`, `utf8mb4` |

Build both:

```bash
pnpm install --frozen-lockfile
pnpm build
```

---

## 2. Environment

Everything in `.env.example` must be set. The ones that matter in production:

```env
NODE_ENV=production
PORT=3001

DATABASE_URL=mysql://inv:STRONG_PASSWORD@db-host:3306/inventory

# Generate fresh, unique values. Rotating these logs everyone out.
JWT_ACCESS_SECRET=<openssl rand -base64 48>
JWT_REFRESH_SECRET=<openssl rand -base64 48>
COOKIE_SECRET=<openssl rand -base64 48>

WEB_ORIGIN=https://inventory.example.com
BUSINESS_TIMEZONE=Asia/Karachi
BASE_CURRENCY=GBP

JOB_POLL_INTERVAL_MS=5000
JOB_RUNNER_ENABLED=true
SETTLEMENT_VARIANCE_TOLERANCE=1.00

# Optional. Without it, errors are logged locally only.
SENTRY_DSN=
```

**`WEB_ORIGIN` is load-bearing.** It is the CORS allow-list and the refresh
cookie only travels to it. Getting it wrong logs everybody out on refresh.

Refresh cookies are `secure` when `NODE_ENV=production`, so the app **must** be
served over HTTPS or logins will not persist.

---

## 3. Database

The application user needs no DDL rights at runtime — migrations are applied
deliberately, not on boot:

```sql
CREATE DATABASE inventory CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci;
CREATE USER 'inv'@'%' IDENTIFIED BY 'STRONG_PASSWORD';
GRANT SELECT, INSERT, UPDATE, DELETE ON inventory.* TO 'inv'@'%';
FLUSH PRIVILEGES;
```

Server settings, in `my.cnf` under `[mysqld]`:

```ini
transaction-isolation = READ-COMMITTED
character-set-server  = utf8mb4
collation-server      = utf8mb4_0900_ai_ci
```

Verify after every upgrade — a server that quietly reverts to `REPEATABLE READ`
produces lock timeouts under concurrent orders, and nothing else will tell you:

```sql
SELECT @@transaction_isolation, @@character_set_server, VERSION();
```

### Migrations

Run as a **separate step before** starting the new code, with a user that has
DDL rights:

```bash
DATABASE_URL=mysql://migrator:...@db-host:3306/inventory pnpm db:migrate
```

Never on process start. Two API instances booting together would race.

---

## 4. Running the API

Any supervisor works. Systemd:

```ini
[Unit]
Description=Inventory API
After=network.target mysql.service

[Service]
Type=simple
User=inventory
WorkingDirectory=/srv/inventory
EnvironmentFile=/srv/inventory/.env
ExecStart=/usr/bin/node apps/api/dist/index.js
Restart=always
RestartSec=5
StandardOutput=journal
StandardError=journal

[Install]
WantedBy=multi-user.target
```

The process handles `SIGTERM`: it stops the job runner, waits for in-flight jobs,
closes Fastify and drains the connection pool. Give it a few seconds to stop.

### Several instances

Safe. Job claiming uses `FOR UPDATE SKIP LOCKED`, and every stock mutation takes
row locks in a consistent order. Put them behind a load balancer; no sticky
sessions are needed, because the access token is a JWT and the refresh token is
looked up in the database.

---

## 5. Serving the web app

`apps/web/dist` is a static SPA. Serve it with a history fallback and proxy
`/api` to the API:

```nginx
server {
  listen 443 ssl http2;
  server_name inventory.example.com;

  root /srv/inventory/apps/web/dist;

  location /api/ {
    proxy_pass http://127.0.0.1:3001;
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
  }

  location / {
    try_files $uri $uri/ /index.html;
  }
}
```

`X-Forwarded-For` matters: the API runs with `trustProxy`, and rate limiting
keys anonymous callers by IP. Without it every request looks like it came from
the proxy.

---

## 6. Backups

```powershell
$env:MYSQL_PWD = "..."
powershell -File scripts\backup.ps1 -OutDir D:\backups
```

Schedule it daily. Then — and this is the part people skip — **prove it restores**:

```powershell
powershell -File scripts\restore.ps1 -File D:\backups\inventory-20260819-020000.sql
```

`restore.ps1` restores into a throwaway database, counts the key tables and runs
the ledger-versus-stock check. A backup nobody has restored is not a backup.

---

## 7. Health checks

| Endpoint | Meaning |
|---|---|
| `GET /health` | The process is up |
| `GET /health/ready` | The database is reachable; 503 if not |

Point the load balancer at `/health/ready`.

---

## 8. What to monitor

Beyond CPU and memory, three things are specific to this system:

1. **`GET /api/inventory/reconcile`** must return `{"ok": true}`. Anything else
   means stock changed outside `applyMovements`, and the numbers cannot be
   trusted until it is explained. The `reconcile_ledger` job raises a critical
   notification, but an external check is worth having too.
2. **Unmatched settlement lines** growing without bound means an import mapper
   has drifted from the platform's export format.
3. **Failed jobs** — `GET /api/admin/jobs?status=failed`.

Schedule the nightly jobs by enqueuing them (a cron calling the API, or a small
script):

```sql
INSERT INTO jobs (type, payload) VALUES ('reconcile_ledger', '{}');
INSERT INTO jobs (type, payload) VALUES ('low_stock_check', '{}');
INSERT INTO jobs (type, payload) VALUES ('purge_idempotency_keys', '{}');
```

---

## 9. Before the first real deployment

- [ ] Change every seeded password (`admin@example.com`, the `inv` DB user, root)
- [ ] Generate fresh JWT and cookie secrets
- [ ] HTTPS in front, `WEB_ORIGIN` set to the real origin
- [ ] `SELECT @@transaction_isolation` returns `READ-COMMITTED`
- [ ] Migrations applied by a separate step, not on boot
- [ ] A backup taken **and restored** successfully
- [ ] `/api/inventory/reconcile` returns `ok: true`
- [ ] Nightly jobs scheduled

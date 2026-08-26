# Inventory & Settlement System

Multi-platform inventory, order and marketplace-settlement system. Sells the same stock across TikTok Shop, eBay and a website, tracks true landed cost, and reconciles what marketplaces actually pay.

## Stack

- pnpm monorepo. `apps/api` (Node 22 + Fastify + TypeScript), `apps/web` (React 19 + Vite + TypeScript), `packages/shared` (Zod schemas and types used by both).
- MySQL 8.4 (locally installed, no Docker) via Drizzle ORM. Migrations with drizzle-kit.
- Background jobs: an in-process runner polling a `jobs` table with `SELECT ... FOR UPDATE SKIP LOCKED`. No Redis, no BullMQ. Keep job *definitions* separate from the job *runner* so BullMQ can be swapped in later without touching job logic.
- Frontend: TanStack Query v5 for all server state, TanStack Table v8, React Hook Form + zodResolver, shadcn/ui + Tailwind v4, Recharts.
- Tests: Vitest against the real `inventory_test` database (TEST_DATABASE_URL), never a mock and never Testcontainers. Migrations run once in globalSetup; every table is truncated in beforeEach. Vitest runs single-fork (`poolOptions.forks.singleFork`) because all workers share one database.

## Architecture

`apps/api/src/modules/<module>/` with `router.ts`, `service.ts`, `repo.ts`, `schema.ts`.
Modules: catalog, inventory, purchasing, orders, fees, settlement, reporting.

- Routers handle HTTP only: parse, validate, call a service, map errors. No business logic, no SQL.
- Services hold all business rules and own transactions.
- Repos hold queries. No business rules.
- `packages/shared` holds every Zod schema. The frontend imports types from there — never redefines them.

## Hard rules — do not violate these

1. **Money is `DECIMAL(18,4)` in MySQL and `decimal.js` in TypeScript.** Never `FLOAT`, never JS `number` arithmetic on money. Quantities are `INT`.

2. **All stock changes go through `apps/api/src/modules/inventory/stock-movement.service.ts` → `applyMovements()`.** Nothing else writes to `stock_items` or `stock_ledger`. Not receiving, not orders, not returns, not adjustments. No exceptions.

3. **`stock_ledger` is append-only.** No UPDATE, no DELETE. Corrections are new rows with a reversal reason.

4. **Every stock or order mutation runs in a DB transaction with `SELECT … FOR UPDATE`** on the affected `stock_items` rows, locked in ascending `(variant_id, warehouse_id)` order to avoid deadlocks.

5. **Every mutating endpoint accepts an `Idempotency-Key` header** and short-circuits on replay via the `idempotency_keys` table.

6. **Every mutation writes an `audit_logs` row** through the shared `withAudit()` wrapper — never ad-hoc inside handlers.

7. **Every endpoint has a Zod schema in `packages/shared` and a `requirePermission()` check.**

8. **COGS is snapshotted onto `order_lines.cogs_unit` at dispatch and never recalculated.** Reports must not recompute historical profit from today's costs.

9. **Computed fees are stored in `order_fees`.** Fee rules are effective-dated. Changing a rule must never alter a past order's numbers.

10. **Nothing is hard-deleted.** Products and variants archive. All foreign keys to variants are `ON DELETE RESTRICT`.

## Domain invariants — assert these in tests

```
available            = on_hand - reserved
projected            = on_hand - reserved + in_transit
reserved            <= on_hand                     (always)
on_hand             >= 0                           (always)
qty_dispatched + qty_cancelled <= qty_ordered      (per order line)
qty_returned        <= qty_dispatched              (per order line)
```

Average cost changes on receipts only:
`new_avg = (on_hand * old_avg + qty * unit_cost) / (on_hand + qty)`

Settlement and profit:
```
estimated_settlement = order_gross - discounts + shipping_charged - sum(fees)
contribution         = settlement - cogs - direct_order_expenses
```

## Order state machine

`draft → confirmed → partially_dispatched → dispatched → delivered`, with `cancelled` from draft/confirmed/partially_dispatched, and `returned`/`partially_returned` after dispatch.

- confirm: `reserved += qty`, ledger type `reservation`
- dispatch(n): `on_hand -= n`, `reserved -= n`, ledger type `sale`, snapshot COGS
- cancel(n) before dispatch: `reserved -= n`, ledger type `release`
- return(n) sellable: `on_hand += n`, ledger type `return`
- return(n) damaged: no on-hand change, ledger type `write_off`

## Conventions

- Migrations via `drizzle-kit generate` only. Never hand-edit a migration after it has been applied anywhere.
- Domain errors extend `AppError` with a code; the Fastify error handler maps codes to HTTP status. Never throw raw strings.
- Timestamps stored UTC. "Today" in reports uses the configured business timezone, not the server's.
- Frontend: no `localStorage` for server data. TanStack Query is the cache.
- Tests colocated as `*.test.ts` next to the service.

## Commands

```
pnpm dev              # api + web together
pnpm --filter api dev
pnpm test             # vitest against inventory_test
pnpm test:watch
pnpm db:generate      # create a migration from schema changes
pnpm db:migrate       # apply migrations
pnpm db:seed
pnpm db:reset         # mysql -u root -p < db/reset.sql, then migrate + seed
pnpm lint && pnpm typecheck
```

MySQL runs as a local service, not in a container. Start it with `net start MySQL84`
(Windows), `brew services start mysql@8.4` (macOS) or `sudo service mysql start` (Linux/WSL).

## Working style I expect

- Plan before writing files. Schema and migration first, reviewed, before any service code.
- Write the service and its tests together, then run the tests and iterate until green.
- Never say "tests omitted for brevity". The invariants above are the entire point of this codebase.
- Concurrency tests must fire genuinely parallel requests with `Promise.all`, not sequential ones. Single-fork Vitest limits workers, not concurrent queries inside one test — do not weaken these tests because of it.
- If a request would violate a hard rule above, say so instead of complying.

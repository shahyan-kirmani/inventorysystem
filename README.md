# Inventory & Settlement System

Multi-platform inventory, order and marketplace-settlement system. Sells the same
stock across TikTok Shop, eBay and a website, tracks true landed cost, and
reconciles what marketplaces actually pay.

Built against the rules in [CLAUDE.md](CLAUDE.md), phase by phase through
[PHASES.md](PHASES.md). All twelve phases are implemented.

---

## Running it

```powershell
powershell -ExecutionPolicy Bypass -File scripts\start-mysql.ps1   # once per reboot
pnpm install
pnpm db:migrate
pnpm db:seed          # roles, permissions and an admin user
pnpm db:seed:demo     # optional: a complete worked example
pnpm dev              # api :3001, web :5173
```

Open <http://localhost:5173> and sign in with the credentials `pnpm db:seed`
printed.

Machine-specific details — where MySQL lives, why it is not a Windows service,
the dev passwords — are in [LOCAL-SETUP.md](LOCAL-SETUP.md).
Production notes are in [DEPLOYMENT.md](DEPLOYMENT.md).

---

## Layout

```
apps/api          Fastify 5 + Drizzle. Modules under src/modules/<name>/
apps/web          React 19 + Vite + TanStack Query
packages/shared   Every Zod schema. The frontend imports types from here.
```

Each API module is `router.ts` (HTTP only) → `service.ts` (business rules, owns
transactions) → `repo.ts` (queries, no rules).

| Module | What it owns |
|---|---|
| `auth`, `admin` | Sessions, RBAC, audit log, jobs |
| `catalog` | Categories, products, variants, warehouses, barcode search |
| `inventory` | **`applyMovements()`**, the stock ledger, reservations |
| `costing` | Cost components, effective-dated build-ups, landed cost |
| `purchasing` | Suppliers, purchase orders, goods receipts |
| `listings` | Platforms, listings, the channel matrix |
| `orders` | Orders, dispatch, returns |
| `fees` | The fee engine and frozen `order_fees` |
| `settlement` | Statement import, matching, reconciliation |
| `reporting` | Dashboard, reorder maths, sales reports |

---

## The two ideas everything rests on

**Every stock change goes through `applyMovements()`.**
[stock-movement.service.ts](apps/api/src/modules/inventory/stock-movement.service.ts)
is the only code that writes to `stock_items` or `stock_ledger`. It locks rows in
a consistent order, validates the whole batch before applying any of it, and
appends to a ledger that is never updated or deleted. Receiving, orders,
transfers, returns and adjustments all funnel through it.

Because of that, `sum(stock_ledger.qty_delta)` must always equal
`stock_items.on_hand`. `GET /api/inventory/reconcile` checks it, the nightly
`reconcile_ledger` job alerts on any drift, and the dashboard shows it.

**Money is `DECIMAL(18,4)` and decimal.js, never a JS number.**
Every monetary value crosses the wire as a fixed-scale string. Rounding happens
once, at the edge.

---

## Commands

```
pnpm dev              api + web together
pnpm test             vitest against inventory_test  (slow — see below)
pnpm typecheck        all three packages
pnpm build            production build of both apps
pnpm e2e              Playwright, against a running app
pnpm db:migrate       apply migrations
pnpm db:seed          roles, permissions, admin user
pnpm db:seed:demo     a full worked example
```

**`pnpm test` takes over ten minutes** — it truncates every table before each
test. Let it finish, do not run two at once, and do not edit source while it
runs. Both mistakes produce failures that look like application bugs and are not.

---

## Things worth knowing before changing anything

- **`transfer_in` and `return` move the average cost.** CLAUDE.md says "average
  cost changes on receipts only"; both of these *are* receipts from the receiving
  warehouse's point of view. Excluding them would value that stock at zero.
- **`cogs_unit` is written once, at dispatch.** A later receipt that moves the
  average must never change what a past order cost.
- **`order_fees` is frozen.** Editing a fee rule changes future orders only. Past
  orders keep the rule's values, snapshotted onto the row.
- **Settlement never force-matches.** One order may receive several lines across
  statements, and refunds settle weeks later. Anything ambiguous goes to the
  unmatched queue for a human.
- **Nothing is hard-deleted.** Products, variants, categories, suppliers and
  platforms archive; every foreign key is `ON DELETE RESTRICT`.

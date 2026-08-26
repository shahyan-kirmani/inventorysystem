# Phase prompts

Paste one block per phase into Claude Code. Run `/clear` between phases. Use plan mode (Shift+Tab) for the first prompt of each phase.

Acceptance criteria are part of the prompt on purpose — they tell Claude what "done" means, and they become the tests.

---

## Phase 0 — Foundation

```
Read CLAUDE.md first, then set up the monorepo foundation.

Deliver:
- pnpm workspace: apps/api (Fastify + TypeScript), apps/web (Vite + React + TypeScript), packages/shared
- Drizzle configured against DATABASE_URL (a locally installed MySQL — the databases already exist, see db/bootstrap.sql), with drizzle-kit scripts
- Fastify app: health check, structured pino logging with request IDs, an AppError class and an error handler mapping error codes to HTTP status
- Auth: users table, register/login/refresh/logout, Argon2id hashing, JWT access token (15 min) plus rotating refresh token in an httpOnly cookie
- RBAC: permissions, roles, role_permissions, user_roles tables; a requirePermission(code) Fastify preHandler; seed the four roles from CLAUDE.md
- withAudit() wrapper writing audit_logs rows with before/after JSON
- Idempotency middleware backed by an idempotency_keys table
- apps/web: Tailwind v4, shadcn/ui init, router, login page, protected app shell with a left sidebar, TanStack Query provider, typed API client, toast + error boundary
- Vitest configured against TEST_DATABASE_URL (the existing local `inventory_test` database): globalSetup runs migrations once, beforeEach truncates all tables with FOREIGN_KEY_CHECKS off, pool 'forks' with singleFork true
- An in-process job runner: a `jobs` table plus a setInterval worker claiming rows with SELECT ... FOR UPDATE SKIP LOCKED. No Redis, no BullMQ. Job definitions live separately from the runner so BullMQ can replace it later.

Acceptance:
- Logging in as admin and calling a protected endpoint succeeds and writes an audit_logs row
- A finance-role user gets 403 on an admin-only route
- Replaying a request with the same Idempotency-Key returns the cached response without re-executing

Start in plan mode. Show me the schema and migration before writing any service code.
```

---

## Phase 1 — Catalog

```
Read CLAUDE.md. Build the catalog module.

Schema: categories (tree with parent_id and path), products, product_variants, warehouses.
Every product gets at least one variant even with no variations — that rule is load-bearing.

Deliver:
- CRUD for categories, products, variants, warehouses
- SKU generation from a prefix plus variant attribute codes, with manual override
- Variant attributes stored as JSON; a generator endpoint producing the cartesian product of supplied attributes
- Barcode search: GET /api/search/barcode?code= resolving sku, barcode or gtin in one indexed query
- Archive/unarchive on products and variants. Archived items are excluded from pickers but fully readable in history
- Web: products list with server-side pagination and filters, variant drawer, Cmd+K command palette wired to barcode search

Acceptance:
- A variant can be created, found by its barcode, archived, and still resolves correctly when referenced by an existing record
- Hard delete is impossible: the FK constraints reject it
```

---

## Phase 2 — Stock foundation (the most important phase)

```
Read CLAUDE.md, especially hard rules 2, 3 and 4. Build the inventory module.

Schema: stock_items (variant_id, warehouse_id, on_hand, reserved, in_transit, avg_unit_cost, unique on variant+warehouse), stock_ledger (append-only, with on_hand_after and reserved_after snapshots, ref_type/ref_id, reason, user_id), stock_reservations.

The centrepiece is applyMovements(tx, movements[]) in stock-movement.service.ts:
1. Sort movements by (variantId, warehouseId) for a consistent lock order
2. SELECT ... FOR UPDATE each stock_items row, creating it if missing
3. Validate ALL movements before applying ANY: on_hand + delta >= 0, reserved + delta >= 0, reserved + delta <= on_hand + delta
4. Recalculate avg_unit_cost for receipt movements only, using the weighted-average formula in CLAUDE.md
5. Update stock_items, then insert stock_ledger rows

Also deliver: manual adjustments with a mandatory reason, stock receiving without a PO, transfers between warehouses, and a ledger viewer with filters.

Acceptance tests (write these, run them, fix until green):
- Receive 10 @ 4.00 then 10 @ 6.00 → on_hand 20, avg_unit_cost exactly 5.0000
- Two concurrent adjustments on the same variant fired with Promise.all produce a correct final quantity and exactly two ledger rows
- Reserving more than available throws InsufficientStockError and writes no ledger rows
- Re-summing all ledger qty_delta for a variant equals stock_items.on_hand

Do not move on until all four pass.
```

---

## Phase 3 — Costing

```
Read CLAUDE.md. Build dynamic product costing.

Schema: cost_component_types (code, name, allocation: per_unit | per_order | percent_of_supplier), variant_costs (effective-dated, per supplier), variant_cost_lines.

Deliver: CRUD for component types, a per-variant cost build-up with effective dates, a landed-cost calculator allocating per_order components across units by quantity, cost history, and a web UI showing the breakdown.

Acceptance: adding a brand new component type requires zero code changes and immediately appears in landed cost. Landed cost and moving-average cost are clearly separate concepts in both the API and the UI.
```

---

## Phase 4 — Suppliers and purchasing

```
Read CLAUDE.md and inventory/stock-movement.service.ts. Build purchasing.

Schema: suppliers, supplier_variants (supplier sku, url, unit price, moq, lead time), purchase_orders, po_lines, goods_receipts, goods_receipt_lines.

Issuing a PO increments in_transit. Receiving decrements in_transit, increments on_hand, and recalculates average cost — all through applyMovements. Partial receipts supported.

Acceptance: issue a PO for 100 → in_transit 100. Receive 60 → on_hand 60, in_transit 40, PO status partially_received. Receive the last 40 → status received, in_transit 0.
```

---

## Phase 5 — Platforms and listings

```
Read CLAUDE.md. Build platforms and listings.

Schema: platforms, listings (variant_id, platform_id, external_listing_id, platform_sku, price, currency, status) with unique constraints on (platform_id, external_listing_id) and (platform_id, platform_sku).

Deliver: platform CRUD, listing CRUD, a per-variant channel matrix showing price and margin side by side against landed cost, and bulk price update.

Acceptance: one variant listed on three platforms at three prices, each showing its own margin.
```

---

## Phase 6 — Orders (largest phase, split it)

### 6a — creation and confirmation

```
Read CLAUDE.md and inventory/stock-movement.service.ts. Reuse applyMovements — do not write to stock tables directly.

Schema: orders and order_lines exactly as specified in CLAUDE.md, with the four quantity columns (qty_ordered, qty_reserved, qty_dispatched, qty_cancelled, qty_returned).

Deliver: createOrder and confirmOrder in orders.service.ts, Zod schemas in packages/shared, a thin router with permission checks, and Vitest tests.

Acceptance:
- Confirming 5 units reduces available by 5 and leaves on_hand unchanged
- Confirming more than available throws InsufficientStockError
- Replaying confirm with the same Idempotency-Key does not double-reserve
- A reservation ledger row exists with qty_delta 0 and reserved_delta 5
```

### 6b — dispatch and partials

```
Add shipments and shipment_lines, and dispatch handling to orders.service.ts.

Dispatch of n units: on_hand -= n, reserved -= n via applyMovements, snapshot cogs_unit from the current avg_unit_cost onto the order line if not already set, and recompute order status.

Acceptance:
- Dispatching 3 of 5 → on_hand -3, reserved -3, status partially_dispatched, cogs_unit populated
- Dispatching the remaining 2 → status dispatched
- cogs_unit does not change when average cost later changes from a new receipt
- Dispatching more than (ordered - dispatched - cancelled) is rejected
```

---

## Phase 7 — Cancellations and returns

```
Read CLAUDE.md and orders.service.ts.

Deliver: full and partial cancellation releasing reservations, returns and return_lines with an RMA number linked to the original order, condition grading (sellable | damaged | missing), sellable returns restocked to a chosen warehouse, damaged returns written off, refund amounts recorded.

Acceptance:
- Cancelling 2 of 5 reserved releases exactly 2, with a release ledger row
- Returning 1 dispatched sellable unit increases on_hand by 1, with a return ledger row whose ref points at the original order_line_id
- Returning more than dispatched is rejected
- Cancelling an already-dispatched quantity is rejected
```

---

## Phase 8 — Fee engine

```
Read CLAUDE.md. Build the fee rules engine.

Schema: fee_types, fee_rules (scope, basis, method, value, min/max, priority, effective dates), fee_rule_tiers, order_fees.

Resolution: collect active rules matching the order's platform and date, keep the most specific scope per fee_type (listing > variant > product > category > platform), sort by priority, evaluate in order so later rules see amounts earlier ones deducted. Store computed results in order_fees — never recompute on read.

Deliver: rule CRUD with a builder UI, the engine, a fee preview on the order screen, an estimated payout breakdown, and a what-if calculator pricing a hypothetical sale on each platform.

Acceptance:
- A TikTok order shows a line-by-line deduction breakdown
- Editing a rule's value leaves already-computed order_fees untouched
- A rule with effective_from tomorrow does not apply to today's orders
```

---

## Phase 9 — Settlement reconciliation

```
Read CLAUDE.md. Build settlement.

Schema: settlements, settlement_lines, order_settlement.

Deliver: CSV import per platform with a mapper interface (one implementation per marketplace format), automatic matching on external_order_id, a manual matching screen for leftovers, variance calculation with a configurable tolerance, an unmatched queue, and contribution reporting.

Important: one order may receive several settlement lines across different statements, and refunds may settle weeks later. Never force a match — leave it in the unmatched queue.

Acceptance:
- Importing a statement auto-matches on external_order_id and flags variances above tolerance
- Contribution reconciles: sum(actual_settlement) - sum(cogs) - sum(direct_expenses)
- An unmatched settlement line is visible and manually assignable
```

---

## Phase 10 — Dashboard, alerts, reorder

```
Read CLAUDE.md. Build reporting.

Deliver:
- Dashboard: open orders, units dispatched, revenue, estimated contribution, low-stock count, unmatched settlements
- Low-stock alerts as a job in the in-process runner from Phase 0, in-app notifications plus email
- Reorder recommendations using: avg_daily_sales over a configurable window, demand over lead time, safety stock, projected stock (on_hand - reserved + in_transit). Show every input on screen alongside the number.
- One-click draft PO from a recommendation
- Reports by date, product and platform, with CSV export

Acceptance: dropping a variant below its reorder point produces a dashboard warning and a notification within one job cycle.
```

---

## Phase 11 — Hardening

```
Read CLAUDE.md. Production hardening.

Deliver: rate limiting, a nightly job re-summing the ledger per variant/warehouse and alerting on any drift from stock_items, mysqldump backup with a tested restore, Sentry, CI installing MySQL as a service action and running migrations plus tests against it, Playwright covering the full order lifecycle, demo seed data, and deployment config.

Acceptance: deliberately corrupting a stock_items row causes the reconciliation job to alert on the next run.
```

---

## Review prompt (run after every phase, with fresh context)

```
/clear

Review the module I just built against CLAUDE.md. Report findings only, don't fix anything yet:
1. Where can stock change outside applyMovements?
2. Where is money handled as a JS number instead of decimal.js?
3. Which mutations are missing an audit log or an idempotency check?
4. Which endpoints are missing a Zod schema or a permission check?
5. Which domain invariants from CLAUDE.md have no test covering them?
```

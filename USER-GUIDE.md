# How the system works, and how to run a day on it

This is the operator's guide. `CLAUDE.md` says how the code is built; this says
what the software does, in the order you will actually do it.

The one sentence version: **you buy stock, you list it on several platforms at
different prices, you sell it, and the system tells you what you really made
once the marketplace has taken its cut.**

---

## The idea behind the whole thing

Most inventory tools tell you how many units you have. This one also tells you
what those units cost you and what the sale actually paid, which are different
questions and much harder ones.

Three ideas hold it together.

**1. Stock is one pool, not one pool per platform.**
A pair of socks does not know whether it will sell on TikTok or eBay. There is
one stock number, and every platform draws from it. That is why you cannot
oversell: confirming an order anywhere reserves from the same pool.

**2. Nothing about money is recalculated after the fact.**
When you dispatch, the cost of that unit is stamped onto the order line and
never changes. When an order is priced, the fees in force *that day* are stored
against it. Change a supplier price or a commission rate tomorrow and last
month's profit stays exactly what it was. Reports are history, not a live
simulation.

**3. Every number can be traced to a row.**
Stock never changes without a ledger entry. Nothing changes without an audit
entry. If a number looks wrong, there is a row that explains it.

---

## The four roles

Everyone signs in as one or more of these. The sidebar only shows what the role
can reach, and the server checks again on every request — hiding a menu is not
security.

| Role | Who it is for | What they can do |
|---|---|---|
| **Admin** | You, or whoever owns the system | Everything, plus users and roles |
| **Manager** | Runs the business day to day | Everything except user administration |
| **Warehouse** | Packing bench, receiving door | Receive, adjust, transfer, dispatch, process returns. Cannot see costs or settlements |
| **Finance** | Bookkeeper, accountant | Costs, fees, settlements, reports. Read-only on stock and orders |

The deliberate split is that **Warehouse cannot see money** and **Finance cannot
move stock**. Someone counting boxes has no business seeing margin, and someone
reconciling a payout should not be able to quietly adjust inventory to make it
balance.

Admin manages this at **Users & roles**. Two things it will refuse to do:
demote the last remaining administrator, and disable them. Changing someone's
roles signs them out, so their new access applies immediately rather than
whenever their session happens to expire.

---

## Setting up, once

Do these in order. Each one is needed by the next.

### 1. Warehouses

**Products → Warehouses.** At minimum one, marked default. Stock is always held
*somewhere*, so you cannot receive anything until a warehouse exists. Add more
only if you genuinely hold stock in more than one place — a spare room counts,
a shelf does not.

### 2. Categories

**Products → Categories.** Used for filtering, reporting, and for setting a fee
rule across a whole group at once ("all electronics pay 8% on TikTok"). Nest
them if it helps. You can skip this and add it later.

### 3. Products and variants

**Products → New product.**

The distinction that matters: a **product** is the thing you sell ("Merino Wool
Socks"); a **variant** is the specific thing you ship ("Red, Large"). Stock,
barcodes, costs and prices all live on the *variant*. Every product has at least
one variant, even if it never varies.

If a product has two axes — colour and size — use **Generate variants** and give
it the axes; it produces every combination. Four colours by three sizes gives
twelve variants in one go.

SKUs are generated from the product's prefix and the variant's attributes
(`SOCKS-RED-L`), or you can type your own. Add barcodes and GTINs here too:
they are what the scanner searches on.

### 4. Suppliers

**Purchasing → Suppliers.** Name, contact, and — importantly — **lead time in
days**. That number drives reorder recommendations later, so a guess is better
than leaving it blank, and an honest guess is better than an optimistic one.

Link suppliers to the variants they sell you, with their price. One variant can
have several suppliers.

### 5. Cost components

**Costing → Component types.** This is where landed cost gets real.

Supplier price is rarely what a unit costs you. Freight, duty, packaging,
inspection, the courier's handling fee — all of it belongs in the unit cost or
your margins are fiction. Create a component type for each, and choose how it is
allocated:

| Allocation | Meaning | Example |
|---|---|---|
| **Per unit** | Charged once for every unit | Packaging at £0.40 each |
| **Per order** | Charged once, then divided by the quantity | £75 freight across 500 units = £0.15 each |
| **% of supplier price** | Scales with what you paid | 12% import duty |

Then on **Costing**, build the cost for each variant: supplier price plus its
components. The screen shows the landed cost per unit and how it was reached.

⚠️ Allocation cannot be changed once a component type is in use. Changing it
would silently reinterpret every stored value that used it. Make a new component
type instead.

### 6. Platforms and listings

**Listings → New platform.** One per sales channel: TikTok Shop, eBay, your
website. Set each one's currency.

**Listings → New listing.** A listing joins one variant to one platform at one
price. The same socks can be £14.99 on your site and £17.49 on TikTok — the
price difference covers the commission. Use **bulk price** to move many at once.
Order lines default to the price you set here.

### 7. Fee rules

**Fees → New fee type**, then **New rule**. This is the second half of knowing
what you made.

A fee rule says: *on this platform, for this thing, charge this much.* Each rule
has:

- **A fee type** — commission, affiliate, transaction, promotion, whatever your
  marketplaces charge.
- **A scope** — the whole platform, a category, a product, a variant, or one
  listing. The most specific matching rule wins, so set a platform-wide default
  and override the exceptions.
- **A basis** — what it is calculated on: order gross, item price, shipping, the
  settlement amount, or a flat charge.
- **A method** — percentage, fixed amount, or tiered.
- **Dates** — from when, and optionally until when.

**Effective dates are the point.** When TikTok changes commission in March, you
do not edit the old rule — you end it and add a new one starting in March.
Orders from February keep February's numbers forever.

### 8. Reorder settings

**Purchasing → Reorder → Settings** on any row. Per variant and warehouse:
safety stock days, the demand window to average over, minimum order quantity,
and optionally a fixed reorder point instead of a calculated one.

### 9. Users

**Users & roles → New user.** Give each person the narrowest role that lets them
do their job.

Everything above is typed in by hand — there is no marketplace integration
anywhere in the system, by design. Every screen that holds data has a form or a
CSV import behind it.

---

## Getting your existing data in

If you are moving off a spreadsheet, do not retype it.

### Products

**Products → Import CSV.** One row per variant. Rows sharing a `product_name`
land on the same product.

```csv
product_name,sku,variant_name,category,brand,barcode,gtin,attributes,weight_grams,sku_prefix,description
Merino Wool Socks,,Red / Large,Socks,Northern Mills,5012345678900,,Colour=Red|Size=L,80,SOCKS,Warm winter socks
Merino Wool Socks,,Blue / Large,Socks,Northern Mills,5012345678917,,Colour=Blue|Size=L,80,SOCKS,
```

- Leave `sku` blank to have one generated.
- `attributes` is `Name=Value` joined by `|`.
- Header spelling is forgiving: `Unit Cost`, `unit_cost` and `unit cost` are the
  same column.
- Two switches: what to do when a SKU already exists (leave it alone, or update
  its details), and whether to create categories the file names but which do not
  exist yet.

### Stock

**Stock → Import CSV.** One row per SKU and warehouse.

```csv
sku,warehouse,qty,unit_cost
SOCKS-RED-L,MAIN,24,4.5000
SOCKS-BLUE-L,MAIN,12,4.5000
```

Choose how `qty` is read:

| Mode | `qty` means | Use it for |
|---|---|---|
| **Receive at cost** | A positive receipt at `unit_cost` | Opening balances, a delivery with no PO |
| **Adjust by** | A signed change: `-3` writes three off | Corrections, breakages |
| **Set on-hand to** | The number you want to end up with | A stocktake |

Only **Receive** moves the average cost — it is the only mode with a cost
attached. The other two are corrections and leave the valuation alone.

A **reason is required**, and it is written onto every ledger row the import
produces. "Opening balances from the old spreadsheet" is a good one.

### How both importers behave

The same rules apply to both, and they are worth knowing before you upload a
thousand rows:

- **Preview first.** The Preview button validates the entire file and shows
  exactly what would happen. It writes nothing.
- **All or nothing.** One bad row rejects the whole file. There is no
  half-imported catalogue to unpick.
- **Every bad row at once.** You do not fix one error, re-upload, and find the
  next. You get the full list, with line numbers.
- **The preview is not an estimate.** It takes the identical path as the real
  run and then rolls back, so the numbers it promises are the numbers you get.

---

## The daily loop

### Buying

**Purchasing → New purchase order.** Pick a supplier, add variants and
quantities, and issue it. The expected date is suggested from the supplier's
lead time, and a blank line price uses their agreed price for that variant.

An issued PO adds its quantity to **in transit** — visible, but not sellable,
because it is not there yet.

When the delivery arrives: open the PO, **Receive**, and enter what actually
turned up. Short deliveries are normal; receive what came and the rest stays
outstanding.

Receiving does three things at once:
1. Moves the units from in-transit to on-hand.
2. Recalculates the average cost:
   `new_avg = (on_hand × old_avg + qty × unit_cost) ÷ (on_hand + qty)`
3. Writes a ledger row.

**This is the only thing that changes average cost.** Adjustments, sales,
returns and transfers never do. That is what keeps historical profit stable.

### Selling

**Orders → New order.** Nothing arrives from a marketplace: you key in what the
platform's own screen says. Pick the platform, search the SKU — the picker shows
what is *available* in the chosen warehouse — and the line price pre-fills from
that platform's listing, editable for when a promotion applied. Tick **Confirm
straight away** to reserve stock in the same step, or leave it off and keep the
order as a draft you can still edit.

```
draft → confirmed → partially_dispatched → dispatched → delivered
```

Plus `cancelled` from anywhere before dispatch, and `returned` /
`partially_returned` after it.

**Confirm** reserves the stock. Available drops; on-hand does not. The units are
still on the shelf, but spoken for, and no other order can take them. If there
is not enough available, confirmation fails rather than promising something you
do not have.

**Dispatch** is when it gets real:
- On-hand drops by the quantity shipped.
- The reservation is consumed.
- **The current landed cost is stamped onto the order line and frozen there.**
- Fees are computed from the rules in force and stored.
- An estimated settlement is calculated.

You can dispatch part of an order. Ship four of six and the order sits at
`partially_dispatched` with two outstanding.

**Cancel** before dispatch releases the reservation — available goes back up,
on-hand was never touched.

**Returns**, after dispatch, come in two flavours, and the difference matters:

| The item came back… | On-hand | Ledger type |
|---|---|---|
| Sellable | Goes up | `return` |
| Damaged | Unchanged | `write_off` |

Damaged stock leaves your inventory permanently and the ledger says so. Do not
put it back just because it physically arrived.

### Four numbers, always

Every stock row shows the same four, and confusing them causes most inventory
mistakes:

| | Meaning |
|---|---|
| **On hand** | Physically in the building |
| **Reserved** | On hand, but promised to a confirmed order |
| **Available** | `on_hand − reserved`. **What you can actually sell** |
| **In transit** | Bought, not arrived. Not sellable yet |

Two rules that always hold, enforced in the database rather than hoped for:
`reserved ≤ on_hand`, and `on_hand ≥ 0`. An operation that would break either is
rejected — the whole operation, not just the offending line.

### Corrections

Something is miscounted, broken, or found behind a shelf: **Stock → Adjust**.
A reason is mandatory. **Receive** takes goods in without a purchase order, and
**Transfer** moves stock between warehouses at the source's average cost. For
more than a handful of lines, use **Import CSV** instead.

Nothing is ever deleted or edited. A correction is a new ledger row pointing at
the old one. The ledger is append-only by design: you can always reconstruct
what the stock was on any date, which you cannot do if history can be rewritten.

---

## Getting paid, and knowing what you made

This is the part that makes the system worth having.

### The two settlement numbers

When you dispatch, the system computes an **estimated settlement** — what you
expect the marketplace to pay:

```
estimated_settlement = order_gross − discounts + shipping_charged − fees
```

Weeks later the marketplace actually pays, and sends a statement. The two
numbers are rarely identical.

### Reconciling

**Settlements → Import statement.** Upload the CSV the marketplace gave you. It
recognises TikTok Shop and eBay formats, and there is a neutral format for
anything else — including your website. Pick the format explicitly or let it
detect one from the headers.

The importer matches statement lines to your orders by external order id.
Whatever it cannot match with confidence goes into an **unmatched queue** for a
human, rather than being guessed at. A wrong match is far more expensive than an
unmatched line, so the importer is deliberately timid.

Work the queue: match, unmatch, or ignore with a note.

### The variance is the signal

Once matched, each order carries estimated *and* actual, and the difference
between them. **A variance outside tolerance gets flagged**, and it usually
means one of three things:

- Your fee rule is out of date — the marketplace changed a rate and you did not.
- A charge you have not modelled at all — a promotion, a dispute, a shipping
  adjustment.
- The marketplace made a mistake, and you now have the evidence.

Chasing variances is how the fee rules stay honest.

### Contribution

```
contribution = settlement − cogs − direct_order_expenses
```

Not revenue, not gross margin: what the sale left you after the marketplace took
its cut and after what the goods actually cost. **Reports** shows it both ways —
estimated (from your fee rules) and reconciled (from what was really paid). Where
they diverge, believe the reconciled one.

---

## Watching it, day to day

### Dashboard

Orders, stock levels, sales, returns and low-stock warnings, filterable by date,
product or platform.

### Low stock and reordering

The system sweeps for low stock on a schedule and raises notifications when
something reaches its reorder level.

**Purchasing → Reorder recommendations** goes further and tells you how much to
buy, from your own sales rate and your supplier's lead time:

```
average daily sales  = units sold in the window ÷ window days
demand over lead time = average daily sales × lead time days
safety stock          = average daily sales × safety stock days
reorder point         = demand over lead time + safety stock
```

Every input is shown next to the recommendation, deliberately — so you can
disagree with the number instead of taking it on faith. If it looks wrong, one
of the inputs is wrong, and you can see which.

Happy with it? **Draft PO** turns a recommendation into a purchase order in one
click.

### Barcode search

Press the command palette shortcut anywhere and scan, or type a SKU, barcode or
GTIN. It resolves straight to the variant. Scanning an old label still works —
the result just comes back marked archived.

### Audit log

**Audit log.** Every mutation, who did it, and what changed, before and after.
The audit row is written in the same database transaction as the change itself,
so it cannot drift from reality: a change that succeeded always has a row here.

### Exports

Every list screen has **Export CSV**. It applies the filters you have on screen
and ignores pagination — you get the whole filtered set, not the page you are
looking at.

Available on: stock levels, the stock ledger, orders, the sales report, and the
contribution report. Money comes out as exact decimal strings, so opening it in
Excel does not round anything.

---

## Retiring things

**Nothing is ever deleted.** Products, variants, categories, suppliers,
platforms and warehouses are *archived*.

An archived product disappears from pickers and defaults out of lists, but every
order, cost and ledger row that references it stays intact and correct. Deleting
would either destroy history or leave orders pointing at nothing.

You can unarchive at any time.

---

## When something looks wrong

| Symptom | Where to look |
|---|---|
| "It says I have stock but I can't sell it" | Reserved. An open confirmed order is holding it. Check Orders |
| "Available is less than I expect" | `available = on_hand − reserved`. Something is reserved |
| "The stock number is just wrong" | Stock → Ledger, filter to that SKU. Every change is there, in order, with who and why |
| "Profit on an old order changed" | It cannot have. Compare against the Audit log |
| "The marketplace paid less than expected" | Settlements → the variance on that order. Usually a fee rule that has aged out |
| "Import rejected my file" | The error list gives line numbers and columns. Fix and re-preview — nothing was written |
| "Someone changed something" | Audit log, filtered by entity type |

There is also a permanent banner on the **Stock** page that compares the ledger
against the stock balances. If those two ever disagree, it says so — that is the
one thing in the system that should never happen.

---

## A worked example, start to finish

You sell merino socks.

1. **Set up.** Warehouse `MAIN`. Category *Socks*. Product *Merino Wool Socks*
   with variants Red/L and Blue/L. Supplier *Northern Mills*, lead time 21 days.

2. **Cost it.** Supplier price £4.00. Freight £75 per order (per-order, over 500
   units = £0.15). Packaging £0.40 per unit. Duty 12% of supplier price = £0.48.
   **Landed cost: £5.03.**

3. **List it.** Website £12.99. TikTok Shop £14.99 — the extra covers TikTok's
   commission.

4. **Set the fees.** TikTok commission 9% of order gross, effective 1 January.
   Affiliate 5%, on the listings that use it.

5. **Buy.** PO to Northern Mills for 500 units. Issued: in-transit 500.
   Delivered: 500 arrive, receive them. On-hand 500, average cost £5.03.

6. **Sell.** TikTok order for 2 × Red/L at £14.99. Confirm → reserved 2,
   available 498. Pack and dispatch → on-hand 498, COGS £5.03 each frozen onto
   the line, fees computed at 9% + 5%.
   ```
   gross          29.98
   fees           −4.20   (14% of gross)
   estimated       25.78
   cogs           −10.06
   contribution    15.72
   ```

7. **Get paid.** TikTok's statement arrives. Import it. That order matched at
   **£24.90** — 88p under. The variance is flagged. Investigating shows TikTok
   added a 3% promotional fee you had not modelled. Add a fee rule for it,
   effective from the date the promotion started. Every future order is right;
   the past stays as it was recorded.

8. **Reorder.** Six weeks later you have sold 180 units. Average 4.3/day. Lead
   time 21 days = 90 units of demand. Safety stock 7 days = 30. Reorder point
   120. On-hand is 320, so nothing yet. When it drops below 120, the dashboard
   says so and the recommendation tells you how much to buy.

---

## The rules the system will not let you break

Worth knowing, because they show up as refusals rather than warnings:

1. Stock never goes negative, and reserved never exceeds on-hand.
2. Average cost only ever moves on a receipt.
3. COGS is snapshotted at dispatch and never recalculated.
4. Changing a fee rule never alters an order that already exists.
5. The stock ledger is append-only. Corrections are new rows.
6. Nothing is hard-deleted.
7. Every change writes an audit row, in the same transaction as the change.
8. A bulk import applies completely or not at all.

If the system refuses something, it is one of these. The refusal is the feature.

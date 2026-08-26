import type {
  Dashboard,
  DashboardQuery,
  DraftPoFromReorderBody,
  Notification,
  NotificationQuery,
  Paginated,
  ReorderQuery,
  ReorderRecommendation,
  SalesReport,
  SalesReportQuery,
  SalesReportRow,
  UpsertReorderSettingsBody,
} from '@inventory/shared';
import { and, asc, count, desc, eq, gte, inArray, isNull, lte, ne, or, sql } from 'drizzle-orm';
import { db, type DbOrTx, type Tx } from '../../db/client';
import {
  notifications,
  orderFees,
  orderLines,
  orderSettlement,
  orders,
  platforms,
  productVariants,
  products,
  reorderSettings,
  settlementLines,
  stockItems,
  stockLedger,
  supplierVariants,
  suppliers,
  warehouses,
} from '../../db/schema/index';
import { combine } from '../catalog/repo';
import { withAudit, type AuditContext } from '../../lib/audit';
import { NotFoundError, ValidationError } from '../../lib/errors';
import { Decimal, toMoneyString } from '../../lib/money';
import * as inventoryRepo from '../inventory/repo';
import * as purchasingService from '../purchasing/service';
import { calculateReorder } from './reorder';

function today(): string {
  return new Date().toISOString().slice(0, 10);
}

function daysAgo(days: number): string {
  return new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);
}

function startOfDay(date: string): string {
  return `${date} 00:00:00.000`;
}

function endOfDay(date: string): string {
  return `${date} 23:59:59.999`;
}

/* -------------------------------------------------------------- dashboard */

export async function getDashboard(query: DashboardQuery): Promise<Dashboard> {
  const from = query.from ?? daysAgo(30);
  const to = query.to ?? today();

  const inWindow = and(
    gte(orders.placedAt, startOfDay(from)),
    lte(orders.placedAt, endOfDay(to)),
  );

  const open = await db
    .select({ value: count() })
    .from(orders)
    .where(inArray(orders.status, ['confirmed', 'partially_dispatched']));

  // Revenue and units come from what actually SHIPPED, not what was ordered.
  const dispatched = await db
    .select({
      units: sql<string>`coalesce(sum(${orderLines.qtyDispatched}), 0)`,
      revenue: sql<string>`coalesce(sum(${orderLines.qtyDispatched} * ${orderLines.unitPrice}), 0)`,
      cogs: sql<string>`coalesce(sum(${orderLines.qtyDispatched} * coalesce(${orderLines.cogsUnit}, 0)), 0)`,
    })
    .from(orderLines)
    .innerJoin(orders, eq(orders.id, orderLines.orderId))
    .where(inWindow);

  const fees = await db
    .select({ total: sql<string>`coalesce(sum(${orderFees.amount}), 0)` })
    .from(orderFees)
    .innerJoin(orders, eq(orders.id, orderFees.orderId))
    .where(and(inWindow, eq(orderFees.isDeduction, true)));

  const revenue = new Decimal(dispatched[0]?.revenue ?? '0');
  const cogs = new Decimal(dispatched[0]?.cogs ?? '0');
  const feeTotal = new Decimal(fees[0]?.total ?? '0');

  const unmatched = await db
    .select({ value: count() })
    .from(settlementLines)
    .where(eq(settlementLines.matchStatus, 'unmatched'));

  const variances = await db
    .select({ value: count() })
    .from(orderSettlement)
    .where(eq(orderSettlement.withinTolerance, false));

  const unread = await db
    .select({ value: count() })
    .from(notifications)
    .where(isNull(notifications.readAt));

  const drift = await inventoryRepo.findLedgerDrift();
  const lowStock = await countLowStock();

  return {
    from,
    to,
    openOrders: open[0]?.value ?? 0,
    unitsDispatched: Number(dispatched[0]?.units ?? 0),
    revenue: toMoneyString(revenue),
    estimatedContribution: toMoneyString(revenue.minus(feeTotal).minus(cogs)),
    lowStockCount: lowStock,
    unmatchedSettlements: unmatched[0]?.value ?? 0,
    settlementVariances: variances[0]?.value ?? 0,
    ledgerDrift: drift.length,
    unreadNotifications: unread[0]?.value ?? 0,
  };
}

/* ------------------------------------------------------------ reorder maths */

interface ReorderRow {
  variantId: number;
  sku: string;
  productName: string;
  warehouseId: number;
  warehouseCode: string;
  onHand: number;
  reserved: number;
  inTransit: number;
  reorderPoint: number | null;
  safetyStockDays: number;
  leadTimeDaysOverride: number | null;
  demandWindowDays: number;
  minOrderQty: number;
  supplierLeadTimeDays: number | null;
  preferredSupplierId: number | null;
  preferredSupplierName: string | null;
  supplierUnitPrice: string | null;
}

/**
 * Stock rows joined to their reorder policy and preferred supplier. Rows without
 * an explicit policy still appear, using the defaults, so a variant nobody has
 * configured is not silently invisible when it runs out.
 */
async function loadReorderRows(warehouseId: number | undefined): Promise<ReorderRow[]> {
  const preferred = db
    .select({
      variantId: supplierVariants.variantId,
      supplierId: supplierVariants.supplierId,
      supplierName: suppliers.name,
      unitPrice: supplierVariants.unitPrice,
      // A raw SQL expression selected inside a subquery must carry its own
      // alias, or referencing it from the outer join fails at runtime.
      leadTimeDays: sql<number | null>`coalesce(${supplierVariants.leadTimeDays}, ${suppliers.leadTimeDays})`
        .mapWith(Number)
        .as('preferred_lead_time_days'),
    })
    .from(supplierVariants)
    .innerJoin(suppliers, eq(suppliers.id, supplierVariants.supplierId))
    .where(
      and(eq(supplierVariants.isPreferred, true), eq(supplierVariants.isArchived, false)),
    )
    .as('preferred');

  return db
    .select({
      variantId: stockItems.variantId,
      sku: productVariants.sku,
      productName: products.name,
      warehouseId: stockItems.warehouseId,
      warehouseCode: warehouses.code,
      onHand: stockItems.onHand,
      reserved: stockItems.reserved,
      inTransit: stockItems.inTransit,
      reorderPoint: reorderSettings.reorderPoint,
      // mapWith(Number) is required: a COALESCE over an integer column comes
      // back from mysql2 as a string, and these are declared as integers.
      safetyStockDays: sql<number>`coalesce(${reorderSettings.safetyStockDays}, 7)`.mapWith(
        Number,
      ),
      leadTimeDaysOverride: reorderSettings.leadTimeDaysOverride,
      demandWindowDays: sql<number>`coalesce(${reorderSettings.demandWindowDays}, 30)`.mapWith(
        Number,
      ),
      minOrderQty: sql<number>`coalesce(${reorderSettings.minOrderQty}, 1)`.mapWith(Number),
      supplierLeadTimeDays: preferred.leadTimeDays,
      preferredSupplierId: preferred.supplierId,
      preferredSupplierName: preferred.supplierName,
      supplierUnitPrice: preferred.unitPrice,
    })
    .from(stockItems)
    .innerJoin(productVariants, eq(productVariants.id, stockItems.variantId))
    .innerJoin(products, eq(products.id, productVariants.productId))
    .innerJoin(warehouses, eq(warehouses.id, stockItems.warehouseId))
    .leftJoin(
      reorderSettings,
      and(
        eq(reorderSettings.variantId, stockItems.variantId),
        eq(reorderSettings.warehouseId, stockItems.warehouseId),
      ),
    )
    .leftJoin(preferred, eq(preferred.variantId, stockItems.variantId))
    .where(
      combine([
        eq(productVariants.isArchived, false),
        eq(warehouses.isArchived, false),
        warehouseId ? eq(stockItems.warehouseId, warehouseId) : undefined,
        // A row explicitly deactivated is excluded; a missing row is included.
        or(isNull(reorderSettings.id), eq(reorderSettings.isActive, true)),
      ]),
    )
    .orderBy(asc(productVariants.sku));
}

/** Units sold (dispatched) per variant/warehouse over the window, from the ledger. */
async function loadDemand(sinceDays: number): Promise<Map<string, number>> {
  const rows = await db
    .select({
      variantId: stockLedger.variantId,
      warehouseId: stockLedger.warehouseId,
      // qty_delta is negative for a sale, so negate it to get units sold.
      units: sql<string>`coalesce(-sum(${stockLedger.qtyDelta}), 0)`,
    })
    .from(stockLedger)
    .where(
      and(
        eq(stockLedger.movementType, 'sale'),
        gte(stockLedger.createdAt, startOfDay(daysAgo(sinceDays))),
      ),
    )
    .groupBy(stockLedger.variantId, stockLedger.warehouseId);

  return new Map(
    rows.map((row) => [`${row.variantId}:${row.warehouseId}`, Number(row.units)]),
  );
}

const DEFAULT_LEAD_TIME_DAYS = 14;

function buildRecommendation(
  row: ReorderRow,
  unitsSold: number,
  reviewPeriodDays: number,
): ReorderRecommendation {
  const leadTimeDays =
    row.leadTimeDaysOverride ?? row.supplierLeadTimeDays ?? DEFAULT_LEAD_TIME_DAYS;

  const result = calculateReorder({
    unitsSoldInWindow: unitsSold,
    demandWindowDays: row.demandWindowDays,
    leadTimeDays,
    safetyStockDays: row.safetyStockDays,
    reviewPeriodDays,
    onHand: row.onHand,
    reserved: row.reserved,
    inTransit: row.inTransit,
    reorderPointOverride: row.reorderPoint,
    minOrderQty: row.minOrderQty,
  });

  return {
    variantId: row.variantId,
    sku: row.sku,
    productName: row.productName,
    warehouseId: row.warehouseId,
    warehouseCode: row.warehouseCode,
    ...result,
    preferredSupplierId: row.preferredSupplierId,
    preferredSupplierName: row.preferredSupplierName,
    supplierUnitPrice: row.supplierUnitPrice,
  };
}

export async function listReorderRecommendations(
  query: ReorderQuery,
): Promise<Paginated<ReorderRecommendation>> {
  const rows = await loadReorderRows(query.warehouseId);
  const windowDays = Math.max(...rows.map((r) => r.demandWindowDays), 30);
  const demand = await loadDemand(windowDays);

  const all = rows
    .map((row) =>
      buildRecommendation(
        row,
        demand.get(`${row.variantId}:${row.warehouseId}`) ?? 0,
        query.reviewPeriodDays,
      ),
    )
    .filter((rec) => (query.onlyBelowPoint ? rec.belowReorderPoint : true))
    // Deepest shortfall first: what to act on now.
    .sort((a, b) => b.shortfall - a.shortfall || a.sku.localeCompare(b.sku, 'en'));

  const start = (query.page - 1) * query.pageSize;

  return {
    data: all.slice(start, start + query.pageSize),
    meta: {
      page: query.page,
      pageSize: query.pageSize,
      total: all.length,
      totalPages: Math.max(1, Math.ceil(all.length / query.pageSize)),
    },
  };
}

async function countLowStock(): Promise<number> {
  const rows = await loadReorderRows(undefined);
  const windowDays = Math.max(...rows.map((r) => r.demandWindowDays), 30);
  const demand = await loadDemand(windowDays);

  return rows.filter(
    (row) =>
      buildRecommendation(row, demand.get(`${row.variantId}:${row.warehouseId}`) ?? 0, 30)
        .belowReorderPoint,
  ).length;
}

export async function upsertReorderSettings(
  input: UpsertReorderSettingsBody,
  ctx: AuditContext,
) {
  await db.transaction(async (tx) => {
    const existing = await tx
      .select()
      .from(reorderSettings)
      .where(
        and(
          eq(reorderSettings.variantId, input.variantId),
          eq(reorderSettings.warehouseId, input.warehouseId),
        ),
      )
      .limit(1);

    await withAudit(
      tx,
      {
        entityType: 'reorder_settings',
        action: existing[0] ? 'update' : 'create',
        entityId: existing[0]?.id ?? null,
        before: existing[0],
        after: input,
        context: ctx,
      },
      async (t) => {
        const values = {
          variantId: input.variantId,
          warehouseId: input.warehouseId,
          reorderPoint: input.reorderPoint ?? null,
          safetyStockDays: input.safetyStockDays,
          leadTimeDaysOverride: input.leadTimeDaysOverride ?? null,
          demandWindowDays: input.demandWindowDays,
          minOrderQty: input.minOrderQty,
          isActive: input.isActive,
        };

        await t.insert(reorderSettings).values(values).onDuplicateKeyUpdate({ set: values });
      },
    );
  });

  return { ok: true };
}

/**
 * One-click draft PO from a set of recommendations. Quantities come from the
 * same maths the screen showed, so what is ordered matches what was suggested.
 */
export async function draftPoFromReorder(
  input: DraftPoFromReorderBody,
  ctx: AuditContext,
) {
  const rows = (await loadReorderRows(input.warehouseId)).filter((row) =>
    input.variantIds.includes(row.variantId),
  );

  if (rows.length === 0) {
    throw new NotFoundError('No stock rows match those variants in that warehouse');
  }

  const windowDays = Math.max(...rows.map((r) => r.demandWindowDays), 30);
  const demand = await loadDemand(windowDays);

  const lines = rows
    .map((row) =>
      buildRecommendation(
        row,
        demand.get(`${row.variantId}:${row.warehouseId}`) ?? 0,
        input.reviewPeriodDays,
      ),
    )
    .filter((rec) => rec.suggestedOrderQty > 0)
    .map((rec) => ({
      variantId: rec.variantId,
      qtyOrdered: rec.suggestedOrderQty,
      // Let purchasing fall back to the agreed supplier price when it has one.
      ...(rec.supplierUnitPrice && rec.preferredSupplierId === input.supplierId
        ? {}
        : { unitPrice: rec.supplierUnitPrice ?? '0.0000' }),
    }));

  if (lines.length === 0) {
    throw new ValidationError('Nothing needs ordering for those variants');
  }

  return purchasingService.createPurchaseOrder(
    {
      supplierId: input.supplierId,
      warehouseId: input.warehouseId,
      currency: 'GBP',
      expectedDate: input.expectedDate ?? null,
      reference: input.reference ?? 'Reorder suggestion',
      notes: 'Raised from reorder recommendations',
      lines,
    },
    ctx,
  );
}

/* ----------------------------------------------------------- notifications */

/**
 * Creates a notification unless an unread one with the same dedupe key already
 * exists — otherwise every job cycle would raise the same low-stock alert again.
 */
export async function notify(
  input: {
    type: (typeof notifications.$inferInsert)['type'];
    severity?: 'info' | 'warning' | 'critical';
    title: string;
    body?: string | null;
    entityType?: string | null;
    entityId?: string | null;
    dedupeKey?: string | null;
    userId?: number | null;
  },
  tx: DbOrTx = db,
): Promise<boolean> {
  if (input.dedupeKey) {
    const existing = await tx
      .select({ id: notifications.id })
      .from(notifications)
      .where(
        and(eq(notifications.dedupeKey, input.dedupeKey), isNull(notifications.readAt)),
      )
      .limit(1);
    if (existing[0]) return false;
  }

  await tx.insert(notifications).values({
    userId: input.userId ?? null,
    type: input.type,
    severity: input.severity ?? 'info',
    title: input.title,
    body: input.body ?? null,
    entityType: input.entityType ?? null,
    entityId: input.entityId ?? null,
    dedupeKey: input.dedupeKey ?? null,
  });

  return true;
}

export async function listNotifications(
  query: NotificationQuery,
  userId: number,
): Promise<Paginated<Notification>> {
  const where = combine([
    // Broadcast notifications plus this user's own.
    or(isNull(notifications.userId), eq(notifications.userId, userId)),
    query.type ? eq(notifications.type, query.type) : undefined,
    query.unreadOnly ? isNull(notifications.readAt) : undefined,
  ]);

  const rows = await db
    .select()
    .from(notifications)
    .where(where)
    .orderBy(desc(notifications.id))
    .limit(query.pageSize)
    .offset((query.page - 1) * query.pageSize);

  const totals = await db.select({ value: count() }).from(notifications).where(where);
  const total = totals[0]?.value ?? 0;

  return {
    data: rows,
    meta: {
      page: query.page,
      pageSize: query.pageSize,
      total,
      totalPages: Math.max(1, Math.ceil(total / query.pageSize)),
    },
  };
}

export async function markNotificationRead(id: number): Promise<Notification> {
  await db
    .update(notifications)
    .set({ readAt: new Date().toISOString().slice(0, 23).replace('T', ' ') })
    .where(eq(notifications.id, id));

  const rows = await db.select().from(notifications).where(eq(notifications.id, id)).limit(1);
  if (!rows[0]) throw new NotFoundError('Notification', id);
  return rows[0];
}

/**
 * The low-stock sweep the job runner calls. Returns how many alerts it raised so
 * the job can log something meaningful.
 */
export async function runLowStockCheck(): Promise<{ checked: number; raised: number }> {
  const rows = await loadReorderRows(undefined);
  const windowDays = Math.max(...rows.map((r) => r.demandWindowDays), 30);
  const demand = await loadDemand(windowDays);

  let raised = 0;

  for (const row of rows) {
    const rec = buildRecommendation(
      row,
      demand.get(`${row.variantId}:${row.warehouseId}`) ?? 0,
      30,
    );
    if (!rec.belowReorderPoint) continue;

    const created = await notify({
      type: 'low_stock',
      severity: rec.projected <= 0 ? 'critical' : 'warning',
      title: `${rec.sku} is below its reorder point in ${rec.warehouseCode}`,
      body:
        `Projected ${rec.projected} against a reorder point of ${rec.reorderPoint}. ` +
        `Suggested order ${rec.suggestedOrderQty} units` +
        (rec.preferredSupplierName ? ` from ${rec.preferredSupplierName}.` : '.'),
      entityType: 'variant',
      entityId: String(rec.variantId),
      dedupeKey: `low_stock:${rec.variantId}:${rec.warehouseId}`,
    });

    if (created) raised += 1;
  }

  return { checked: rows.length, raised };
}

/* --------------------------------------------------------------- reports */

export async function salesReport(query: SalesReportQuery): Promise<SalesReport> {
  const from = query.from ?? null;
  const to = query.to ?? null;

  const where = combine([
    from ? gte(orders.placedAt, startOfDay(from)) : undefined,
    to ? lte(orders.placedAt, endOfDay(to)) : undefined,
    query.platformId ? eq(orders.platformId, query.platformId) : undefined,
    query.productId ? eq(productVariants.productId, query.productId) : undefined,
    ne(orders.status, 'draft'),
  ]);

  const keyColumn = {
    date: sql<string>`date(${orders.placedAt})`,
    product: sql<string>`cast(${products.id} as char)`,
    variant: sql<string>`cast(${productVariants.id} as char)`,
    platform: sql<string>`cast(${platforms.id} as char)`,
  }[query.groupBy];

  const labelColumn = {
    date: sql<string>`date(${orders.placedAt})`,
    product: products.name,
    variant: productVariants.sku,
    platform: platforms.name,
  }[query.groupBy];

  const rows = await db
    .select({
      key: keyColumn,
      label: labelColumn,
      orderCount: sql<string>`count(distinct ${orders.id})`,
      units: sql<string>`coalesce(sum(${orderLines.qtyDispatched}), 0)`,
      revenue: sql<string>`coalesce(sum(${orderLines.qtyDispatched} * ${orderLines.unitPrice}), 0)`,
      cogs: sql<string>`coalesce(sum(${orderLines.qtyDispatched} * coalesce(${orderLines.cogsUnit}, 0)), 0)`,
    })
    .from(orderLines)
    .innerJoin(orders, eq(orders.id, orderLines.orderId))
    .innerJoin(productVariants, eq(productVariants.id, orderLines.variantId))
    .innerJoin(products, eq(products.id, productVariants.productId))
    .innerJoin(platforms, eq(platforms.id, orders.platformId))
    .where(where)
    .groupBy(keyColumn, labelColumn)
    .orderBy(asc(keyColumn));

  // Fees are per ORDER, not per line, so they are summed separately and then
  // apportioned only where the grouping makes that meaningful.
  const feeRows = await db
    .select({
      key: query.groupBy === 'date'
        ? sql<string>`date(${orders.placedAt})`
        : query.groupBy === 'platform'
          ? sql<string>`cast(${platforms.id} as char)`
          : sql<string>`'*'`,
      total: sql<string>`coalesce(sum(${orderFees.amount}), 0)`,
    })
    .from(orderFees)
    .innerJoin(orders, eq(orders.id, orderFees.orderId))
    .innerJoin(platforms, eq(platforms.id, orders.platformId))
    .where(and(where, eq(orderFees.isDeduction, true)))
    .groupBy(
      query.groupBy === 'date'
        ? sql`date(${orders.placedAt})`
        : query.groupBy === 'platform'
          ? sql`cast(${platforms.id} as char)`
          : sql`'*'`,
    );

  const feesByKey = new Map(feeRows.map((row) => [String(row.key), new Decimal(row.total)]));
  const groupingCarriesFees = query.groupBy === 'date' || query.groupBy === 'platform';

  const zero = new Decimal(0);
  let totalOrders = 0;
  let totalUnits = 0;
  let totalRevenue = zero;
  let totalCogs = zero;
  let totalFees = zero;

  const reportRows: SalesReportRow[] = rows.map((row) => {
    const revenue = new Decimal(row.revenue);
    const cogs = new Decimal(row.cogs);
    const fees = groupingCarriesFees ? (feesByKey.get(String(row.key)) ?? zero) : zero;
    const contribution = revenue.minus(fees).minus(cogs);

    totalOrders += Number(row.orderCount);
    totalUnits += Number(row.units);
    totalRevenue = totalRevenue.plus(revenue);
    totalCogs = totalCogs.plus(cogs);
    totalFees = totalFees.plus(fees);

    return {
      key: String(row.key),
      label: String(row.label),
      orderCount: Number(row.orderCount),
      unitsDispatched: Number(row.units),
      revenue: toMoneyString(revenue),
      cogs: toMoneyString(cogs),
      fees: toMoneyString(fees),
      contribution: toMoneyString(contribution),
      contributionPercent: revenue.isZero()
        ? '0.00'
        : contribution.dividedBy(revenue).times(100).toFixed(2),
    };
  });

  // For groupings that cannot carry fees per row, the total still must.
  if (!groupingCarriesFees) {
    totalFees = feesByKey.get('*') ?? zero;
  }

  const totalContribution = totalRevenue.minus(totalFees).minus(totalCogs);

  return {
    groupBy: query.groupBy,
    from,
    to,
    rows: reportRows,
    totals: {
      key: 'total',
      label: 'Total',
      orderCount: totalOrders,
      unitsDispatched: totalUnits,
      revenue: toMoneyString(totalRevenue),
      cogs: toMoneyString(totalCogs),
      fees: toMoneyString(totalFees),
      contribution: toMoneyString(totalContribution),
      contributionPercent: totalRevenue.isZero()
        ? '0.00'
        : totalContribution.dividedBy(totalRevenue).times(100).toFixed(2),
    },
  };
}

/** RFC-4180 CSV: quote anything containing a comma, quote or newline. */
export function toCsv(report: SalesReport): string {
  const escape = (value: string | number): string => {
    const text = String(value);
    return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  };

  const header = [
    'key',
    'label',
    'orders',
    'units_dispatched',
    'revenue',
    'cogs',
    'fees',
    'contribution',
    'contribution_percent',
  ];

  const line = (row: SalesReportRow) =>
    [
      row.key,
      row.label,
      row.orderCount,
      row.unitsDispatched,
      row.revenue,
      row.cogs,
      row.fees,
      row.contribution,
      row.contributionPercent,
    ]
      .map(escape)
      .join(',');

  return [header.join(','), ...report.rows.map(line), line(report.totals)].join('\n');
}

export type { Tx };

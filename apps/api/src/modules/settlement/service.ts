import type {
  ContributionReport,
  ImportResult,
  ImportSettlementBody,
  OrderReconciliation,
  Paginated,
  Settlement,
  SettlementLine,
  SettlementLineQuery,
  SettlementQuery,
} from '@inventory/shared';
import { and, asc, count, desc, eq, gte, like, lte, or, sql } from 'drizzle-orm';
import { db, type DbOrTx, type Tx } from '../../db/client';
import {
  orderSettlement,
  orders,
  platforms,
  settlementLines,
  settlements,
} from '../../db/schema/index';
import { env } from '../../config/env';
import { combine } from '../catalog/repo';
import { withAudit, type AuditContext } from '../../lib/audit';
import { ConflictError, NotFoundError, ValidationError } from '../../lib/errors';
import { Decimal, toMoneyString } from '../../lib/money';
import * as feesService from '../fees/service';
import { detectMapper, getMapper, parseCsv } from './mappers';

/**
 * Settlement reconciliation.
 *
 * Nothing here forces a match. An order may receive several lines across
 * different statements, and a refund may settle weeks after the sale, so a line
 * with no obvious order stays in the unmatched queue for a human rather than
 * being attached to the nearest plausible order.
 */

const TOLERANCE = new Decimal(process.env.SETTLEMENT_VARIANCE_TOLERANCE ?? '1.00');

function nowSql(): string {
  return new Date().toISOString().slice(0, 23).replace('T', ' ');
}

function isDuplicateKey(err: unknown): boolean {
  return (err as { code?: string })?.code === 'ER_DUP_ENTRY';
}

/* -------------------------------------------------------------- loading */

async function loadSettlement(id: number, tx: DbOrTx = db): Promise<Settlement> {
  const rows = await tx
    .select({ settlement: settlements, platformCode: platforms.code })
    .from(settlements)
    .innerJoin(platforms, eq(platforms.id, settlements.platformId))
    .where(eq(settlements.id, id))
    .limit(1);

  const found = rows[0];
  if (!found) throw new NotFoundError('Settlement', id);

  const unmatched = await tx
    .select({ value: count() })
    .from(settlementLines)
    .where(
      and(eq(settlementLines.settlementId, id), eq(settlementLines.matchStatus, 'unmatched')),
    );

  const statedTotal = found.settlement.statedTotal;

  return {
    id: found.settlement.id,
    reference: found.settlement.reference,
    platformId: found.settlement.platformId,
    platformCode: found.platformCode,
    status: found.settlement.status,
    periodStart: found.settlement.periodStart,
    periodEnd: found.settlement.periodEnd,
    statedTotal,
    importedTotal: found.settlement.importedTotal,
    totalVariance:
      statedTotal === null
        ? null
        : toMoneyString(new Decimal(statedTotal).minus(found.settlement.importedTotal)),
    currency: found.settlement.currency,
    fileName: found.settlement.fileName,
    rowCount: found.settlement.rowCount,
    matchedCount: found.settlement.matchedCount,
    unmatchedCount: unmatched[0]?.value ?? 0,
    notes: found.settlement.notes,
    createdAt: found.settlement.createdAt,
  };
}

export async function getSettlement(id: number): Promise<Settlement> {
  return loadSettlement(id);
}

/* -------------------------------------------------------- reconciliation */

/**
 * Recomputes one order's reconciliation from whatever lines are attached to it
 * right now. Called after every match, unmatch and import.
 *
 *   variance     = actual - estimated
 *   contribution = actual - cogs
 *
 * A variance beyond the configured tolerance is flagged, never auto-accepted.
 */
export async function reconcileOrder(orderId: number, tx: Tx): Promise<OrderReconciliation> {
  const payout = await feesService.getOrderPayout(orderId);

  const attached = await tx
    .select({
      total: sql<string>`coalesce(sum(${settlementLines.netAmount}), 0)`,
      lineCount: count(),
    })
    .from(settlementLines)
    .where(eq(settlementLines.orderId, orderId));

  const actual = new Decimal(attached[0]?.total ?? '0');
  const estimated = new Decimal(payout.estimatedSettlement);
  const variance = actual.minus(estimated);
  const cogs = new Decimal(payout.totalCogs);
  const lineCount = attached[0]?.lineCount ?? 0;

  const withinTolerance = variance.abs().lessThanOrEqualTo(TOLERANCE);

  const values = {
    orderId,
    estimatedSettlement: toMoneyString(estimated),
    actualSettlement: toMoneyString(actual),
    variance: toMoneyString(variance),
    withinTolerance,
    lineCount,
    totalCogs: toMoneyString(cogs),
    contribution: toMoneyString(actual.minus(cogs)),
    currency: payout.currency,
  };

  await tx
    .insert(orderSettlement)
    .values(values)
    .onDuplicateKeyUpdate({ set: { ...values, lastReconciledAt: nowSql() } });

  const order = await tx
    .select({ orderNumber: orders.orderNumber, platformCode: platforms.code })
    .from(orders)
    .innerJoin(platforms, eq(platforms.id, orders.platformId))
    .where(eq(orders.id, orderId))
    .limit(1);

  return {
    orderId,
    orderNumber: order[0]?.orderNumber ?? '',
    platformCode: order[0]?.platformCode ?? '',
    currency: payout.currency,
    estimatedSettlement: values.estimatedSettlement,
    actualSettlement: values.actualSettlement,
    variance: values.variance,
    withinTolerance,
    lineCount,
    totalCogs: values.totalCogs,
    contribution: values.contribution,
    lastReconciledAt: nowSql(),
  };
}

/* ------------------------------------------------------------------ import */

/**
 * Imports one statement file.
 *
 * Matching is on external_order_id within the same platform, and only ever
 * automatic when exactly one order matches. Anything else lands in the unmatched
 * queue — a wrong match is far more expensive than an unmatched line.
 */
export async function importSettlement(
  input: ImportSettlementBody,
  ctx: AuditContext,
): Promise<ImportResult> {
  const parsed = parseCsv(input.csv);

  const mapper = input.mapper ? getMapper(input.mapper) : detectMapper(parsed.headers);
  if (!mapper) {
    throw new ValidationError(
      'No mapper matches this file — supply `mapper` explicitly or check the headers',
      { headers: parsed.headers },
    );
  }

  const missing = mapper.requiredHeaders.filter((header) => !parsed.headers.includes(header));
  if (missing.length > 0) {
    throw new ValidationError(`This file is missing required columns for ${mapper.code}`, {
      missing,
      headers: parsed.headers,
    });
  }

  const skipped: ImportResult['skipped'] = [];
  const mapped = parsed.rows.flatMap((row, index) => {
    const rowNumber = index + 2; // 1-based, plus the header line
    const raw = parsed.rawRows[index] ?? '';
    const line = mapper.mapRow(row, rowNumber, raw);

    if (!line) {
      skipped.push({ rowNumber, reason: 'the mapper rejected this row' });
      return [];
    }
    if (line.externalOrderId === null && new Decimal(line.netAmount).isZero()) {
      skipped.push({ rowNumber, reason: 'no order id and a zero amount' });
      return [];
    }
    return [line];
  });

  if (input.dryRun) {
    return {
      dryRun: true,
      mapper: mapper.code,
      settlement: null,
      rowsParsed: parsed.rows.length,
      rowsImported: mapped.length,
      autoMatched: 0,
      unmatched: mapped.length,
      skipped,
      flaggedVariances: [],
    };
  }

  const platform = await db
    .select()
    .from(platforms)
    .where(eq(platforms.id, input.platformId))
    .limit(1);
  if (!platform[0]) throw new NotFoundError('Platform', input.platformId);

  const { settlementId, autoMatched, touchedOrderIds } = await db
    .transaction(async (tx) => {
      const importedTotal = mapped.reduce(
        (sum, line) => sum.plus(line.netAmount),
        new Decimal(0),
      );

      const [res] = await tx.insert(settlements).values({
        reference: input.reference,
        platformId: input.platformId,
        status: 'imported',
        periodStart: input.periodStart ?? null,
        periodEnd: input.periodEnd ?? null,
        statedTotal: input.statedTotal ? toMoneyString(input.statedTotal) : null,
        importedTotal: toMoneyString(importedTotal),
        currency: input.currency ?? platform[0]!.currency,
        fileName: input.fileName ?? null,
        rowCount: mapped.length,
        notes: input.notes ?? null,
        importedBy: ctx.userId ?? null,
      });
      const newSettlementId = res.insertId;

      // Resolve each external id to an order on THIS platform. A duplicate
      // external id is ambiguous, so it stays unmatched.
      const externalIds = [
        ...new Set(mapped.map((l) => l.externalOrderId).filter((id): id is string => id !== null)),
      ];

      const orderMatches = new Map<string, number[]>();
      for (const externalId of externalIds) {
        const found = await tx
          .select({ id: orders.id })
          .from(orders)
          .where(
            and(
              eq(orders.platformId, input.platformId),
              eq(orders.externalOrderId, externalId),
            ),
          );
        orderMatches.set(
          externalId,
          found.map((f) => f.id),
        );
      }

      let matched = 0;
      const touched = new Set<number>();

      for (const line of mapped) {
        const candidates =
          line.externalOrderId === null ? [] : (orderMatches.get(line.externalOrderId) ?? []);
        const orderId = candidates.length === 1 ? candidates[0]! : null;

        if (orderId !== null) {
          matched += 1;
          touched.add(orderId);
        }

        await tx.insert(settlementLines).values({
          settlementId: newSettlementId,
          externalOrderId: line.externalOrderId,
          lineType: line.lineType,
          description: line.description,
          grossAmount: line.grossAmount,
          feeAmount: line.feeAmount,
          netAmount: line.netAmount,
          currency: line.currency,
          postedAt: line.postedAt,
          matchStatus: orderId === null ? 'unmatched' : 'auto',
          orderId,
          matchedBy: orderId === null ? null : (ctx.userId ?? null),
          matchedAt: orderId === null ? null : nowSql(),
          matchNote:
            candidates.length > 1
              ? `${candidates.length} orders share this external id — matched by hand`
              : null,
          rawRow: line.rawRow,
          rowNumber: line.rowNumber,
        });
      }

      await tx
        .update(settlements)
        .set({ matchedCount: matched })
        .where(eq(settlements.id, newSettlementId));

      await withAudit(
        tx,
        {
          entityType: 'settlement',
          action: 'create',
          entityId: newSettlementId,
          after: {
            reference: input.reference,
            mapper: mapper.code,
            rows: mapped.length,
            autoMatched: matched,
          },
          context: ctx,
        },
        async () => undefined,
      );

      return {
        settlementId: newSettlementId,
        autoMatched: matched,
        touchedOrderIds: [...touched],
      };
    })
    .catch((err) => {
      if (isDuplicateKey(err)) {
        throw new ConflictError('A statement with that reference already exists for this platform');
      }
      throw err;
    });

  // Reconcile every order this import touched, and report the ones outside
  // tolerance so the operator sees them immediately rather than in a report.
  const flaggedVariances: ImportResult['flaggedVariances'] = [];
  for (const orderId of touchedOrderIds) {
    const result = await db.transaction(async (tx) => reconcileOrder(orderId, tx));
    if (!result.withinTolerance) {
      flaggedVariances.push({
        orderId: result.orderId,
        orderNumber: result.orderNumber,
        estimatedSettlement: result.estimatedSettlement,
        actualSettlement: result.actualSettlement,
        variance: result.variance,
      });
    }
  }

  return {
    dryRun: false,
    mapper: mapper.code,
    settlement: await loadSettlement(settlementId),
    rowsParsed: parsed.rows.length,
    rowsImported: mapped.length,
    autoMatched,
    unmatched: mapped.length - autoMatched,
    skipped,
    flaggedVariances,
  };
}

/* ---------------------------------------------------------------- matching */

export async function matchLine(
  lineId: number,
  orderId: number,
  note: string | null | undefined,
  ctx: AuditContext,
): Promise<SettlementLine> {
  const affected = await db.transaction(async (tx) => {
    const rows = await tx
      .select()
      .from(settlementLines)
      .where(eq(settlementLines.id, lineId))
      .for('update')
      .limit(1);
    const line = rows[0];
    if (!line) throw new NotFoundError('Settlement line', lineId);

    const order = await tx.select().from(orders).where(eq(orders.id, orderId)).limit(1);
    if (!order[0]) throw new NotFoundError('Order', orderId);

    const previousOrderId = line.orderId;

    await withAudit(
      tx,
      {
        entityType: 'settlement_line',
        action: 'update',
        entityId: lineId,
        before: { matchStatus: line.matchStatus, orderId: previousOrderId },
        after: { matchStatus: 'manual', orderId },
        context: ctx,
      },
      async (t) => {
        await t
          .update(settlementLines)
          .set({
            matchStatus: 'manual',
            orderId,
            matchedBy: ctx.userId ?? null,
            matchedAt: nowSql(),
            matchNote: note ?? null,
          })
          .where(eq(settlementLines.id, lineId));
      },
    );

    return { previousOrderId, orderId };
  });

  // Both the old and the new order need re-reconciling.
  for (const id of new Set([affected.previousOrderId, affected.orderId])) {
    if (id !== null) await db.transaction(async (tx) => reconcileOrder(id, tx));
  }

  return getSettlementLine(lineId);
}

export async function unmatchLine(
  lineId: number,
  note: string | null | undefined,
  ctx: AuditContext,
): Promise<SettlementLine> {
  const previousOrderId = await db.transaction(async (tx) => {
    const rows = await tx
      .select()
      .from(settlementLines)
      .where(eq(settlementLines.id, lineId))
      .for('update')
      .limit(1);
    const line = rows[0];
    if (!line) throw new NotFoundError('Settlement line', lineId);

    await withAudit(
      tx,
      {
        entityType: 'settlement_line',
        action: 'update',
        entityId: lineId,
        before: { matchStatus: line.matchStatus, orderId: line.orderId },
        after: { matchStatus: 'unmatched', orderId: null },
        context: ctx,
      },
      async (t) => {
        await t
          .update(settlementLines)
          .set({
            matchStatus: 'unmatched',
            orderId: null,
            matchedBy: null,
            matchedAt: null,
            matchNote: note ?? null,
          })
          .where(eq(settlementLines.id, lineId));
      },
    );

    return line.orderId;
  });

  if (previousOrderId !== null) {
    await db.transaction(async (tx) => reconcileOrder(previousOrderId, tx));
  }

  return getSettlementLine(lineId);
}

/** Parks a line that legitimately has no order — a platform-level adjustment. */
export async function ignoreLine(
  lineId: number,
  note: string,
  ctx: AuditContext,
): Promise<SettlementLine> {
  const previousOrderId = await db.transaction(async (tx) => {
    const rows = await tx
      .select()
      .from(settlementLines)
      .where(eq(settlementLines.id, lineId))
      .limit(1);
    const line = rows[0];
    if (!line) throw new NotFoundError('Settlement line', lineId);

    await withAudit(
      tx,
      {
        entityType: 'settlement_line',
        action: 'update',
        entityId: lineId,
        before: { matchStatus: line.matchStatus },
        after: { matchStatus: 'ignored', note },
        context: ctx,
      },
      async (t) => {
        await t
          .update(settlementLines)
          .set({ matchStatus: 'ignored', orderId: null, matchNote: note })
          .where(eq(settlementLines.id, lineId));
      },
    );

    return line.orderId;
  });

  if (previousOrderId !== null) {
    await db.transaction(async (tx) => reconcileOrder(previousOrderId, tx));
  }

  return getSettlementLine(lineId);
}

/* --------------------------------------------------------------- querying */

const lineColumns = {
  id: settlementLines.id,
  settlementId: settlementLines.settlementId,
  externalOrderId: settlementLines.externalOrderId,
  lineType: settlementLines.lineType,
  description: settlementLines.description,
  grossAmount: settlementLines.grossAmount,
  feeAmount: settlementLines.feeAmount,
  netAmount: settlementLines.netAmount,
  currency: settlementLines.currency,
  postedAt: settlementLines.postedAt,
  matchStatus: settlementLines.matchStatus,
  orderId: settlementLines.orderId,
  orderNumber: orders.orderNumber,
  matchNote: settlementLines.matchNote,
  rowNumber: settlementLines.rowNumber,
} as const;

export async function getSettlementLine(id: number): Promise<SettlementLine> {
  const rows = await db
    .select(lineColumns)
    .from(settlementLines)
    .leftJoin(orders, eq(orders.id, settlementLines.orderId))
    .where(eq(settlementLines.id, id))
    .limit(1);

  const line = rows[0];
  if (!line) throw new NotFoundError('Settlement line', id);
  return line;
}

export async function listSettlementLines(
  query: SettlementLineQuery,
): Promise<Paginated<SettlementLine>> {
  const where = combine([
    query.settlementId ? eq(settlementLines.settlementId, query.settlementId) : undefined,
    query.matchStatus ? eq(settlementLines.matchStatus, query.matchStatus) : undefined,
    query.orderId ? eq(settlementLines.orderId, query.orderId) : undefined,
    query.platformId ? eq(settlements.platformId, query.platformId) : undefined,
    query.search
      ? or(
          like(settlementLines.externalOrderId, `%${query.search}%`),
          like(settlementLines.description, `%${query.search}%`),
        )
      : undefined,
  ]);

  const direction = query.order === 'asc' ? asc : desc;

  const rows = await db
    .select(lineColumns)
    .from(settlementLines)
    .innerJoin(settlements, eq(settlements.id, settlementLines.settlementId))
    .leftJoin(orders, eq(orders.id, settlementLines.orderId))
    .where(where)
    .orderBy(direction(settlementLines.id))
    .limit(query.pageSize)
    .offset((query.page - 1) * query.pageSize);

  const totals = await db
    .select({ value: count() })
    .from(settlementLines)
    .innerJoin(settlements, eq(settlements.id, settlementLines.settlementId))
    .where(where);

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

export async function listSettlements(query: SettlementQuery): Promise<Paginated<Settlement>> {
  const where = combine([
    query.platformId ? eq(settlements.platformId, query.platformId) : undefined,
  ]);

  const rows = await db
    .select({ id: settlements.id })
    .from(settlements)
    .where(where)
    .orderBy(desc(settlements.id))
    .limit(query.pageSize)
    .offset((query.page - 1) * query.pageSize);

  const totals = await db.select({ value: count() }).from(settlements).where(where);
  const total = totals[0]?.value ?? 0;

  const data = await Promise.all(rows.map((row) => loadSettlement(row.id)));

  return {
    data,
    meta: {
      page: query.page,
      pageSize: query.pageSize,
      total,
      totalPages: Math.max(1, Math.ceil(total / query.pageSize)),
    },
  };
}

export async function listReconciliations(query: {
  page: number;
  pageSize: number;
  platformId?: number;
  onlyVariances: boolean;
}): Promise<Paginated<OrderReconciliation>> {
  const where = combine([
    query.onlyVariances ? eq(orderSettlement.withinTolerance, false) : undefined,
    query.platformId ? eq(orders.platformId, query.platformId) : undefined,
  ]);

  const rows = await db
    .select({
      row: orderSettlement,
      orderNumber: orders.orderNumber,
      platformCode: platforms.code,
    })
    .from(orderSettlement)
    .innerJoin(orders, eq(orders.id, orderSettlement.orderId))
    .innerJoin(platforms, eq(platforms.id, orders.platformId))
    .where(where)
    .orderBy(desc(orderSettlement.id))
    .limit(query.pageSize)
    .offset((query.page - 1) * query.pageSize);

  const totals = await db
    .select({ value: count() })
    .from(orderSettlement)
    .innerJoin(orders, eq(orders.id, orderSettlement.orderId))
    .where(where);

  const total = totals[0]?.value ?? 0;

  return {
    data: rows.map((r) => ({
      orderId: r.row.orderId,
      orderNumber: r.orderNumber,
      platformCode: r.platformCode,
      currency: r.row.currency,
      estimatedSettlement: r.row.estimatedSettlement,
      actualSettlement: r.row.actualSettlement,
      variance: r.row.variance,
      withinTolerance: r.row.withinTolerance,
      lineCount: r.row.lineCount,
      totalCogs: r.row.totalCogs,
      contribution: r.row.contribution,
      lastReconciledAt: r.row.lastReconciledAt,
    })),
    meta: {
      page: query.page,
      pageSize: query.pageSize,
      total,
      totalPages: Math.max(1, Math.ceil(total / query.pageSize)),
    },
  };
}

/**
 * Contribution across a period, from what was ACTUALLY paid rather than what was
 * estimated:  contribution = sum(actual_settlement) - sum(cogs)
 */
export async function contributionReport(query: {
  from?: string;
  to?: string;
  platformId?: number;
}): Promise<ContributionReport> {
  const where = combine([
    query.platformId ? eq(orders.platformId, query.platformId) : undefined,
    query.from ? gte(orders.placedAt, `${query.from} 00:00:00.000`) : undefined,
    query.to ? lte(orders.placedAt, `${query.to} 23:59:59.999`) : undefined,
  ]);

  const rows = await db
    .select({
      platformId: orders.platformId,
      platformCode: platforms.code,
      estimated: orderSettlement.estimatedSettlement,
      actual: orderSettlement.actualSettlement,
      variance: orderSettlement.variance,
      cogs: orderSettlement.totalCogs,
      contribution: orderSettlement.contribution,
      withinTolerance: orderSettlement.withinTolerance,
    })
    .from(orderSettlement)
    .innerJoin(orders, eq(orders.id, orderSettlement.orderId))
    .innerJoin(platforms, eq(platforms.id, orders.platformId))
    .where(where);

  const zero = new Decimal(0);
  const byPlatform = new Map<
    number,
    { platformCode: string; orderCount: number; actual: Decimal; cogs: Decimal; contribution: Decimal }
  >();

  let totalEstimated = zero;
  let totalActual = zero;
  let totalVariance = zero;
  let totalCogs = zero;
  let totalContribution = zero;
  let varianceCount = 0;

  for (const row of rows) {
    totalEstimated = totalEstimated.plus(row.estimated);
    totalActual = totalActual.plus(row.actual);
    totalVariance = totalVariance.plus(row.variance);
    totalCogs = totalCogs.plus(row.cogs);
    totalContribution = totalContribution.plus(row.contribution);
    if (!row.withinTolerance) varianceCount += 1;

    const bucket = byPlatform.get(row.platformId) ?? {
      platformCode: row.platformCode,
      orderCount: 0,
      actual: zero,
      cogs: zero,
      contribution: zero,
    };
    bucket.orderCount += 1;
    bucket.actual = bucket.actual.plus(row.actual);
    bucket.cogs = bucket.cogs.plus(row.cogs);
    bucket.contribution = bucket.contribution.plus(row.contribution);
    byPlatform.set(row.platformId, bucket);
  }

  return {
    from: query.from ?? null,
    to: query.to ?? null,
    orderCount: rows.length,
    totalEstimated: toMoneyString(totalEstimated),
    totalActual: toMoneyString(totalActual),
    totalVariance: toMoneyString(totalVariance),
    totalCogs: toMoneyString(totalCogs),
    totalContribution: toMoneyString(totalContribution),
    varianceCount,
    byPlatform: [...byPlatform.entries()].map(([platformId, bucket]) => ({
      platformId,
      platformCode: bucket.platformCode,
      orderCount: bucket.orderCount,
      totalActual: toMoneyString(bucket.actual),
      totalCogs: toMoneyString(bucket.cogs),
      totalContribution: toMoneyString(bucket.contribution),
    })),
  };
}

export { env };

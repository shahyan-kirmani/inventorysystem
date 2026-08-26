import type {
  CreateFeeRuleBody,
  CreateFeeTypeBody,
  FeeRule,
  FeeRuleQuery,
  FeeType,
  OrderFee,
  OrderPayout,
  Paginated,
  UpdateFeeRuleBody,
  WhatIfBody,
  WhatIfResult,
  WhatIfRow,
} from '@inventory/shared';
import { db, type DbOrTx, type Tx } from '../../db/client';
import type { feeRules, feeTypes } from '../../db/schema/index';
import { withAudit, type AuditContext } from '../../lib/audit';
import { ConflictError, NotFoundError, ValidationError } from '../../lib/errors';
import { Decimal, toMoneyString } from '../../lib/money';
import * as catalogRepo from '../catalog/repo';
import * as costingService from '../costing/service';
import * as listingsRepo from '../listings/repo';
import * as ordersRepo from '../orders/repo';
import { loadOrder } from '../orders/service';
import { computeFees, type CandidateRule, type FeeContext } from './engine';
import * as repo from './repo';

function today(): string {
  return new Date().toISOString().slice(0, 10);
}

function isDuplicateKey(err: unknown): boolean {
  return (err as { code?: string })?.code === 'ER_DUP_ENTRY';
}

/* --------------------------------------------------------------- fee types */

function toFeeType(row: typeof feeTypes.$inferSelect): FeeType {
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    description: row.description,
    isDeduction: row.isDeduction,
    sortOrder: row.sortOrder,
    isActive: row.isActive,
    createdAt: row.createdAt,
  };
}

export async function listFeeTypes(includeInactive: boolean): Promise<FeeType[]> {
  return (await repo.listFeeTypes(includeInactive)).map(toFeeType);
}

export async function createFeeType(
  input: CreateFeeTypeBody,
  ctx: AuditContext,
): Promise<FeeType> {
  const id = await db
    .transaction(async (tx) =>
      withAudit(
        tx,
        {
          entityType: 'fee_type',
          action: 'create',
          entityIdFrom: (newId: number) => newId,
          afterFrom: (newId: number) => ({ id: newId, ...input }),
          context: ctx,
        },
        (t) => repo.insertFeeType(input, t),
      ),
    )
    .catch((err) => {
      if (isDuplicateKey(err)) throw new ConflictError('That fee type code is already in use');
      throw err;
    });

  const row = await repo.findFeeTypeById(id);
  return toFeeType(row!);
}

/* --------------------------------------------------------------- fee rules */

async function loadFeeRule(id: number, tx: DbOrTx = db): Promise<FeeRule> {
  const found = await repo.findFeeRuleById(id, tx);
  if (!found) throw new NotFoundError('Fee rule', id);

  const tiers = await repo.listTiers(id, tx);

  return {
    id: found.rule.id,
    feeTypeId: found.rule.feeTypeId,
    feeCode: found.feeCode,
    feeName: found.feeName,
    isDeduction: found.isDeduction,
    scope: found.rule.scope,
    platformId: found.rule.platformId,
    platformCode: found.platformCode,
    categoryId: found.rule.categoryId,
    productId: found.rule.productId,
    variantId: found.rule.variantId,
    listingId: found.rule.listingId,
    basis: found.rule.basis,
    method: found.rule.method,
    value: found.rule.value,
    minAmount: found.rule.minAmount,
    maxAmount: found.rule.maxAmount,
    priority: found.rule.priority,
    effectiveFrom: found.rule.effectiveFrom,
    effectiveTo: found.rule.effectiveTo,
    notes: found.rule.notes,
    tiers: tiers.map((tier) => ({
      id: tier.id,
      minBasis: tier.minBasis,
      maxBasis: tier.maxBasis,
      method: tier.method,
      value: tier.value,
    })),
  };
}

export async function getFeeRule(id: number): Promise<FeeRule> {
  return loadFeeRule(id);
}

export async function createFeeRule(
  input: CreateFeeRuleBody,
  ctx: AuditContext,
): Promise<FeeRule> {
  const id = await db.transaction(async (tx) => {
    const feeType = await repo.findFeeTypeById(input.feeTypeId, tx);
    if (!feeType) throw new NotFoundError('Fee type', input.feeTypeId);
    if (!feeType.isActive) throw new ValidationError('That fee type is inactive');

    const platform = await listingsRepo.findPlatformById(input.platformId, tx);
    if (!platform) throw new NotFoundError('Platform', input.platformId);

    if (input.effectiveTo && input.effectiveTo <= input.effectiveFrom) {
      throw new ValidationError('effectiveTo must be after effectiveFrom');
    }

    return withAudit(
      tx,
      {
        entityType: 'fee_rule',
        action: 'create',
        entityIdFrom: (newId: number) => newId,
        afterFrom: (newId: number) => ({ id: newId, ...input }),
        context: ctx,
      },
      async (t) => {
        const ruleId = await repo.insertFeeRule(
          {
            feeTypeId: input.feeTypeId,
            scope: input.scope,
            platformId: input.platformId,
            categoryId: input.categoryId ?? null,
            productId: input.productId ?? null,
            variantId: input.variantId ?? null,
            listingId: input.listingId ?? null,
            basis: input.basis,
            method: input.method,
            value: toMoneyString(input.value),
            minAmount: input.minAmount ? toMoneyString(input.minAmount) : null,
            maxAmount: input.maxAmount ? toMoneyString(input.maxAmount) : null,
            priority: input.priority,
            effectiveFrom: input.effectiveFrom,
            effectiveTo: input.effectiveTo ?? null,
            notes: input.notes ?? null,
          },
          t,
        );

        await repo.insertTiers(
          input.tiers.map((tier) => ({
            feeRuleId: ruleId,
            minBasis: toMoneyString(tier.minBasis),
            maxBasis: tier.maxBasis ? toMoneyString(tier.maxBasis) : null,
            method: tier.method,
            value: toMoneyString(tier.value),
          })),
          t,
        );

        return ruleId;
      },
    );
  });

  return loadFeeRule(id);
}

/**
 * Editing a rule changes it from now on. It does NOT touch any order_fees row
 * already computed — hard rule 9. Past orders keep the numbers they were
 * charged, which is why order_fees snapshots the rule's values.
 */
export async function updateFeeRule(
  id: number,
  input: UpdateFeeRuleBody,
  ctx: AuditContext,
): Promise<FeeRule> {
  await db.transaction(async (tx) => {
    const before = await loadFeeRule(id, tx);

    await withAudit(
      tx,
      {
        entityType: 'fee_rule',
        action: 'update',
        entityId: id,
        before,
        after: input,
        context: ctx,
      },
      async (t) => {
        const values: Partial<typeof feeRules.$inferInsert> = {};
        if (input.value !== undefined) values.value = toMoneyString(input.value);
        if (input.minAmount !== undefined) {
          values.minAmount = input.minAmount ? toMoneyString(input.minAmount) : null;
        }
        if (input.maxAmount !== undefined) {
          values.maxAmount = input.maxAmount ? toMoneyString(input.maxAmount) : null;
        }
        if (input.priority !== undefined) values.priority = input.priority;
        if (input.effectiveFrom !== undefined) values.effectiveFrom = input.effectiveFrom;
        if (input.effectiveTo !== undefined) values.effectiveTo = input.effectiveTo ?? null;
        if (input.notes !== undefined) values.notes = input.notes ?? null;

        if (Object.keys(values).length > 0) await repo.updateFeeRule(id, values, t);

        if (input.tiers !== undefined) {
          await repo.deleteTiers(id, t);
          await repo.insertTiers(
            input.tiers.map((tier) => ({
              feeRuleId: id,
              minBasis: toMoneyString(tier.minBasis),
              maxBasis: tier.maxBasis ? toMoneyString(tier.maxBasis) : null,
              method: tier.method,
              value: toMoneyString(tier.value),
            })),
            t,
          );
        }
      },
    );
  });

  return loadFeeRule(id);
}

export async function listFeeRules(query: FeeRuleQuery): Promise<Paginated<FeeRule>> {
  const { ids, total } = await repo.listFeeRules({
    platformId: query.platformId,
    feeTypeId: query.feeTypeId,
    scope: query.scope,
    asOf: query.asOf,
    page: query.page,
    pageSize: query.pageSize,
    order: query.order,
  });

  const data = await Promise.all(ids.map((id) => loadFeeRule(id)));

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

/* ------------------------------------------------------------- computation */

/** Turns database rows into the engine's candidate shape. */
async function buildCandidates(
  platformId: number,
  asOf: string,
  lines: { orderLineId: number; variantId: number; listingId: number | null }[],
  tx: DbOrTx,
): Promise<CandidateRule[]> {
  const variantIds = [...new Set(lines.map((l) => l.variantId))];
  const listingIds = [
    ...new Set(lines.map((l) => l.listingId).filter((id): id is number => id !== null)),
  ];

  const { categoryIds, productIds } = await repo.resolveScopeIds(variantIds, tx);
  // Per-line scope, so a product- or category-scoped rule on the item_price
  // basis charges only on its own lines rather than on the whole order.
  const perVariant = await repo.resolveVariantScopes(variantIds, tx);

  const rows = await repo.findCandidateRules(
    platformId,
    asOf,
    { categoryIds, productIds, variantIds, listingIds },
    tx,
  );

  const candidates: CandidateRule[] = [];

  for (const row of rows) {
    const tiers = row.rule.method === 'tiered' ? await repo.listTiers(row.rule.id, tx) : [];

    // Which of the order's lines this rule actually covers, so an item_price
    // rule charges only on what it matched.
    const matchedLineIds = lines
      .filter((line) => {
        const scope = perVariant.get(line.variantId);
        switch (row.rule.scope) {
          case 'listing':
            return line.listingId === row.rule.listingId;
          case 'variant':
            return line.variantId === row.rule.variantId;
          case 'product':
            return scope?.productId === row.rule.productId;
          case 'category':
            return (
              row.rule.categoryId !== null &&
              (scope?.categoryIds.includes(row.rule.categoryId) ?? false)
            );
          case 'platform':
            return true;
          default: {
            const unreachable: never = row.rule.scope;
            throw new Error(`Unhandled fee scope: ${String(unreachable)}`);
          }
        }
      })
      .map((line) => line.orderLineId);

    candidates.push({
      ruleId: row.rule.id,
      feeTypeId: row.rule.feeTypeId,
      feeCode: row.feeCode,
      feeName: row.feeName,
      isDeduction: row.isDeduction,
      scope: row.rule.scope,
      basis: row.rule.basis,
      method: row.rule.method,
      value: row.rule.value,
      minAmount: row.rule.minAmount,
      maxAmount: row.rule.maxAmount,
      priority: row.rule.priority,
      effectiveFrom: row.rule.effectiveFrom,
      tiers: tiers.map((tier) => ({
        minBasis: tier.minBasis,
        maxBasis: tier.maxBasis,
        method: tier.method,
        value: tier.value,
      })),
      matchedLineIds,
    });
  }

  return candidates;
}

/**
 * Computes and FREEZES the fees for an order.
 *
 * Hard rule 9: the results are stored in order_fees and never recomputed on
 * read. Re-running this on an order that already has fees is refused unless
 * `recompute` is set, which exists for correcting a genuine mistake and is
 * audited as such.
 */
export async function computeOrderFees(
  orderId: number,
  options: { recompute?: boolean; asOf?: string },
  ctx: AuditContext,
): Promise<OrderPayout> {
  await db.transaction(async (tx) => {
    const order = await ordersRepo.lockOrder(orderId, tx);
    if (!order) throw new NotFoundError('Order', orderId);

    const existing = await repo.countOrderFees(orderId, tx);
    if (existing > 0 && !options.recompute) {
      throw new ConflictError(
        'Fees are already computed for this order; pass recompute to replace them',
        { existingFees: existing },
      );
    }

    const lines = await ordersRepo.listOrderLines(orderId, tx);
    if (lines.length === 0) throw new ValidationError('This order has no lines');

    // Fees are resolved as of the day the order was PLACED, so a rule that
    // starts tomorrow cannot apply to today's order.
    const asOf = options.asOf ?? (order.placedAt ?? order.createdAt).slice(0, 10);

    const candidates = await buildCandidates(
      order.platformId,
      asOf,
      lines.map((line) => ({
        orderLineId: line.id,
        variantId: line.variantId,
        listingId: line.listingId,
      })),
      tx,
    );

    const context: FeeContext = {
      orderGross: order.orderGross,
      discounts: order.discounts,
      shippingCharged: order.shippingCharged,
      lineTotals: lines.map((line) => ({
        orderLineId: line.id,
        total: toMoneyString(
          new Decimal(line.unitPrice).times(line.qtyOrdered).minus(line.lineDiscount),
        ),
      })),
    };

    const result = computeFees(candidates, context);

    await withAudit(
      tx,
      {
        entityType: 'order_fees',
        action: 'execute',
        entityId: orderId,
        before: existing > 0 ? { replacedFees: existing } : undefined,
        after: {
          asOf,
          totalFees: result.totalFees,
          estimatedSettlement: result.estimatedSettlement,
          fees: result.fees,
        },
        context: ctx,
      },
      async (t) => {
        if (existing > 0) await repo.deleteOrderFees(orderId, t);

        await repo.insertOrderFees(
          result.fees.map((fee) => ({
            orderId,
            feeTypeId: fee.feeTypeId,
            feeRuleId: fee.ruleId,
            feeCode: fee.feeCode,
            feeName: fee.feeName,
            scope: fee.scope,
            basis: fee.basis,
            method: fee.method,
            ruleValue: fee.ruleValue,
            basisAmount: fee.basisAmount,
            amount: fee.amount,
            isDeduction: fee.isDeduction,
            sequence: fee.sequence,
          })),
          t,
        );
      },
    );
  });

  return getOrderPayout(orderId);
}

function toOrderFee(row: Awaited<ReturnType<typeof repo.listOrderFees>>[number]): OrderFee {
  return {
    id: row.id,
    feeTypeId: row.feeTypeId,
    feeRuleId: row.feeRuleId,
    feeCode: row.feeCode,
    feeName: row.feeName,
    scope: row.scope,
    basis: row.basis,
    method: row.method,
    ruleValue: row.ruleValue,
    basisAmount: row.basisAmount,
    amount: row.amount,
    isDeduction: row.isDeduction,
    sequence: row.sequence,
  };
}

/**
 * The payout breakdown. Fees are read from order_fees exactly as stored — never
 * recomputed, so a rule change cannot alter what this order shows.
 */
export async function getOrderPayout(orderId: number): Promise<OrderPayout> {
  const order = await loadOrder(orderId);
  const feeRows = await repo.listOrderFees(orderId);
  const fees = feeRows.map(toOrderFee);

  const totalFees = fees
    .filter((fee) => fee.isDeduction)
    .reduce((sum, fee) => sum.plus(fee.amount), new Decimal(0));

  const estimatedSettlement = new Decimal(order.orderGross)
    .minus(order.discounts)
    .plus(order.shippingCharged)
    .minus(totalFees);

  return {
    orderId,
    orderNumber: order.orderNumber,
    currency: order.currency,
    orderGross: order.orderGross,
    discounts: order.discounts,
    shippingCharged: order.shippingCharged,
    fees,
    totalFees: toMoneyString(totalFees),
    estimatedSettlement: toMoneyString(estimatedSettlement),
    totalCogs: order.totalCogs,
    estimatedContribution: toMoneyString(estimatedSettlement.minus(order.totalCogs)),
    feesComputed: fees.length > 0,
  };
}

/* ---------------------------------------------------------- what-if pricing */

/**
 * Prices a hypothetical sale on every platform, deducting each platform's fees
 * and the variant's landed cost. This is the number that actually matters when
 * choosing a channel — unlike the phase 5 channel matrix, it is after fees.
 */
export async function whatIf(input: WhatIfBody): Promise<WhatIfResult> {
  const variant = await catalogRepo.findVariantById(input.variantId);
  if (!variant) throw new NotFoundError('Variant', input.variantId);

  const asOf = input.asOf ?? today();
  const platforms = await listingsRepo.listPlatforms(false);
  const selected = input.platformIds
    ? platforms.filter((p) => input.platformIds!.includes(p.id))
    : platforms;

  const costing = await costingService.getVariantCostingSummary(input.variantId, {
    quantity: input.qty,
    asOf,
  });
  const landedUnitCost = costing.landed?.landedUnitCost ?? null;

  const rows: WhatIfRow[] = [];

  for (const platform of selected) {
    const listing = await ordersRepo.findActiveListing(input.variantId, platform.id);
    const price = input.price ?? listing?.price;
    if (price === undefined) continue; // not listed and no price supplied

    const gross = new Decimal(price).times(input.qty);

    const candidates = await buildCandidates(
      platform.id,
      asOf,
      [
        {
          orderLineId: 1,
          variantId: input.variantId,
          listingId: listing?.id ?? null,
        },
      ],
      db,
    );

    const result = computeFees(candidates, {
      orderGross: toMoneyString(gross),
      discounts: '0.0000',
      shippingCharged: toMoneyString(input.shippingCharged),
      lineTotals: [{ orderLineId: 1, total: toMoneyString(gross) }],
    });

    const totalCost =
      landedUnitCost === null ? null : new Decimal(landedUnitCost).times(input.qty);
    const contribution =
      totalCost === null ? null : new Decimal(result.estimatedSettlement).minus(totalCost);

    rows.push({
      platformId: platform.id,
      platformCode: platform.code,
      platformName: platform.name,
      listingId: listing?.id ?? null,
      price: toMoneyString(price),
      qty: input.qty,
      shippingCharged: toMoneyString(input.shippingCharged),
      gross: toMoneyString(gross),
      fees: result.fees.map((fee, index) => ({
        id: index,
        feeTypeId: fee.feeTypeId,
        feeRuleId: fee.ruleId,
        feeCode: fee.feeCode,
        feeName: fee.feeName,
        scope: fee.scope,
        basis: fee.basis,
        method: fee.method,
        ruleValue: fee.ruleValue,
        basisAmount: fee.basisAmount,
        amount: fee.amount,
        isDeduction: fee.isDeduction,
        sequence: fee.sequence,
      })),
      totalFees: result.totalFees,
      estimatedSettlement: result.estimatedSettlement,
      landedUnitCost,
      totalCost: totalCost === null ? null : toMoneyString(totalCost),
      contribution: contribution === null ? null : toMoneyString(contribution),
      contributionPercent:
        contribution === null || gross.isZero()
          ? null
          : contribution.dividedBy(gross).times(100).toFixed(2),
    });
  }

  return {
    variantId: input.variantId,
    sku: variant.sku,
    productName: costing.productName,
    asOf,
    rows,
  };
}

export type { Tx };

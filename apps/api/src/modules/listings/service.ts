import type {
  BulkPriceUpdateBody,
  BulkPriceUpdateResult,
  ChannelMatrix,
  ChannelMatrixRow,
  CreateListingBody,
  CreatePlatformBody,
  Listing,
  ListingQuery,
  ListingStatus,
  Paginated,
  Platform,
  UpdateListingBody,
  UpdatePlatformBody,
} from '@inventory/shared';
import { LISTING_TRANSITIONS } from '@inventory/shared';
import { db, type DbOrTx } from '../../db/client';
import type { listings, platforms } from '../../db/schema/index';
import { withAudit, type AuditContext } from '../../lib/audit';
import {
  ConflictError,
  InvalidStateTransitionError,
  NotFoundError,
  ValidationError,
} from '../../lib/errors';
import { Decimal, toMoneyString } from '../../lib/money';
import * as catalogRepo from '../catalog/repo';
import * as costingService from '../costing/service';
import * as repo from './repo';

function nowSql(): string {
  return new Date().toISOString().slice(0, 23).replace('T', ' ');
}

function isDuplicateKey(err: unknown): boolean {
  return (err as { code?: string })?.code === 'ER_DUP_ENTRY';
}

function asConflict(err: unknown, fallback: string): never {
  if (isDuplicateKey(err)) {
    const message = String((err as { sqlMessage?: string }).sqlMessage ?? '');
    if (message.includes('platform_external_uq')) {
      throw new ConflictError('Another listing on this platform already uses that listing id');
    }
    if (message.includes('platform_sku_uq')) {
      throw new ConflictError('Another listing on this platform already uses that SKU');
    }
    if (message.includes('platforms_code_uq')) {
      throw new ConflictError('That platform code is already in use');
    }
    throw new ConflictError(fallback);
  }
  throw err;
}

/* ---------------------------------------------------------------- platforms */

function toPlatform(row: typeof platforms.$inferSelect): Platform {
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    kind: row.kind,
    currency: row.currency,
    listingUrlTemplate: row.listingUrlTemplate,
    sortOrder: row.sortOrder,
    isArchived: row.isArchived,
    notes: row.notes,
    createdAt: row.createdAt,
  };
}

export async function listPlatforms(includeArchived: boolean): Promise<Platform[]> {
  const rows = await repo.listPlatforms(includeArchived);
  return rows.map(toPlatform);
}

export async function getPlatform(id: number): Promise<Platform> {
  const row = await repo.findPlatformById(id);
  if (!row) throw new NotFoundError('Platform', id);
  return toPlatform(row);
}

export async function createPlatform(
  input: CreatePlatformBody,
  ctx: AuditContext,
): Promise<Platform> {
  const id = await db
    .transaction(async (tx) =>
      withAudit(
        tx,
        {
          entityType: 'platform',
          action: 'create',
          entityIdFrom: (newId: number) => newId,
          afterFrom: (newId: number) => ({ id: newId, ...input }),
          context: ctx,
        },
        (t) => repo.insertPlatform(input, t),
      ),
    )
    .catch((err) => asConflict(err, 'Platform conflicts with an existing one'));

  return getPlatform(id);
}

export async function updatePlatform(
  id: number,
  input: UpdatePlatformBody,
  ctx: AuditContext,
): Promise<Platform> {
  await db
    .transaction(async (tx) => {
      const before = await repo.findPlatformById(id, tx);
      if (!before) throw new NotFoundError('Platform', id);

      await withAudit(
        tx,
        {
          entityType: 'platform',
          action: 'update',
          entityId: id,
          before: toPlatform(before),
          after: input,
          context: ctx,
        },
        (t) => repo.updatePlatform(id, input, t),
      );
    })
    .catch((err) => asConflict(err, 'Platform conflicts with an existing one'));

  return getPlatform(id);
}

export async function setPlatformArchived(
  id: number,
  isArchived: boolean,
  ctx: AuditContext,
): Promise<Platform> {
  await db.transaction(async (tx) => {
    const before = await repo.findPlatformById(id, tx);
    if (!before) throw new NotFoundError('Platform', id);
    if (before.isArchived === isArchived) return;

    // Archiving a platform that is still selling would hide live listings from
    // the pickers while orders keep arriving against them.
    if (isArchived) {
      const active = await repo.countListingsOnPlatform(id, tx);
      if (active > 0) {
        throw new ValidationError('End or pause the active listings on this platform first', {
          activeListings: active,
        });
      }
    }

    await withAudit(
      tx,
      {
        entityType: 'platform',
        action: isArchived ? 'archive' : 'restore',
        entityId: id,
        before: { isArchived: before.isArchived },
        after: { isArchived },
        context: ctx,
      },
      (t) => repo.updatePlatform(id, { isArchived, archivedAt: isArchived ? nowSql() : null }, t),
    );
  });

  return getPlatform(id);
}

/* ----------------------------------------------------------------- listings */

type ListingRow = Awaited<ReturnType<typeof repo.listListingsForVariant>>[number];

function toListing(row: ListingRow): Listing {
  return { ...row };
}

export async function getListing(id: number): Promise<Listing> {
  const row = await repo.findListingById(id);
  if (!row) throw new NotFoundError('Listing', id);
  return toListing(row);
}

export async function listListings(query: ListingQuery): Promise<Paginated<Listing>> {
  const { rows, total } = await repo.listListings({
    variantId: query.variantId,
    productId: query.productId,
    platformId: query.platformId,
    status: query.status,
    search: query.search,
    page: query.page,
    pageSize: query.pageSize,
    order: query.order,
  });

  return {
    data: rows.map(toListing),
    meta: {
      page: query.page,
      pageSize: query.pageSize,
      total,
      totalPages: Math.max(1, Math.ceil(total / query.pageSize)),
    },
  };
}

/** Builds the public listing URL when the platform defines a template. */
function resolveUrl(
  template: string | null,
  externalListingId: string | null,
  explicit: string | null,
): string | null {
  if (explicit) return explicit;
  if (!template || !externalListingId) return null;
  return template.replace('{id}', externalListingId);
}

export async function createListing(
  input: CreateListingBody,
  ctx: AuditContext,
): Promise<Listing> {
  const id = await db
    .transaction(async (tx) => {
      const variant = await catalogRepo.findVariantById(input.variantId, tx);
      if (!variant) throw new NotFoundError('Variant', input.variantId);
      if (variant.isArchived) throw new ValidationError('Cannot list an archived variant');

      const platform = await repo.findPlatformById(input.platformId, tx);
      if (!platform) throw new NotFoundError('Platform', input.platformId);
      if (platform.isArchived) throw new ValidationError('Cannot list on an archived platform');

      if (new Decimal(input.price).isNegative()) {
        throw new ValidationError('Price cannot be negative');
      }

      const values = {
        variantId: input.variantId,
        platformId: input.platformId,
        externalListingId: input.externalListingId ?? null,
        platformSku: input.platformSku ?? null,
        title: input.title ?? null,
        price: toMoneyString(input.price),
        currency: input.currency ?? platform.currency,
        status: input.status,
        url: resolveUrl(
          platform.listingUrlTemplate,
          input.externalListingId ?? null,
          input.url ?? null,
        ),
        notes: input.notes ?? null,
        listedAt: input.status === 'active' ? nowSql() : null,
      };

      return withAudit(
        tx,
        {
          entityType: 'listing',
          action: 'create',
          entityIdFrom: (newId: number) => newId,
          afterFrom: (newId: number) => ({ id: newId, ...values }),
          context: ctx,
        },
        (t) => repo.insertListing(values, t),
      );
    })
    .catch((err) => asConflict(err, 'Listing conflicts with an existing one'));

  return getListing(id);
}

export async function updateListing(
  id: number,
  input: UpdateListingBody,
  ctx: AuditContext,
): Promise<Listing> {
  await db
    .transaction(async (tx) => {
      const before = await repo.findListingRow(id, tx);
      if (!before) throw new NotFoundError('Listing', id);

      if (input.status !== undefined && input.status !== before.status) {
        if (!LISTING_TRANSITIONS[before.status].includes(input.status)) {
          throw new InvalidStateTransitionError(before.status, input.status, 'Listing');
        }
      }

      if (input.price !== undefined && new Decimal(input.price).isNegative()) {
        throw new ValidationError('Price cannot be negative');
      }

      const values: Partial<typeof listings.$inferInsert> = {};
      if (input.externalListingId !== undefined) {
        values.externalListingId = input.externalListingId ?? null;
      }
      if (input.platformSku !== undefined) values.platformSku = input.platformSku ?? null;
      if (input.title !== undefined) values.title = input.title ?? null;
      if (input.price !== undefined) values.price = toMoneyString(input.price);
      if (input.currency !== undefined) values.currency = input.currency;
      if (input.url !== undefined) values.url = input.url ?? null;
      if (input.notes !== undefined) values.notes = input.notes ?? null;

      if (input.status !== undefined) {
        values.status = input.status;
        if (input.status === 'active' && before.listedAt === null) values.listedAt = nowSql();
        if (input.status === 'ended') values.endedAt = nowSql();
      }

      await withAudit(
        tx,
        {
          entityType: 'listing',
          action: 'update',
          entityId: id,
          before,
          after: values,
          context: ctx,
        },
        (t) => repo.updateListing(id, values, t),
      );
    })
    .catch((err) => asConflict(err, 'Listing conflicts with an existing one'));

  return getListing(id);
}

/* ------------------------------------------------------------ bulk pricing */

/**
 * Sets or shifts the price of many listings at once. Every change is computed in
 * Decimal, and `dryRun` returns the whole plan without writing so the operator
 * can see what a 10% rise actually does before committing to it.
 */
export async function bulkUpdatePrices(
  input: BulkPriceUpdateBody,
  ctx: AuditContext,
): Promise<BulkPriceUpdateResult> {
  const selected = await repo.selectListingsForBulk({
    listingIds: input.listingIds,
    platformId: input.platformId,
    status: input.status,
  });

  if (selected.length === 0) {
    throw new NotFoundError('No listings match that selection');
  }

  const minPrice = input.minPrice === undefined ? null : new Decimal(input.minPrice);

  const changes = selected.map((row) => {
    const oldPrice = new Decimal(row.price);

    let newPrice: Decimal;
    if (input.price !== undefined) {
      newPrice = new Decimal(input.price);
    } else if (input.adjustPercent !== undefined) {
      newPrice = oldPrice.times(new Decimal(100).plus(input.adjustPercent)).dividedBy(100);
    } else {
      newPrice = oldPrice.plus(new Decimal(input.adjustAmount!));
    }

    let clampedToMinimum = false;
    if (minPrice !== null && newPrice.lessThan(minPrice)) {
      newPrice = minPrice;
      clampedToMinimum = true;
    }

    if (newPrice.isNegative()) {
      throw new ValidationError('That adjustment would make a price negative', {
        listingId: row.id,
        oldPrice: row.price,
      });
    }

    return {
      listingId: row.id,
      sku: row.sku,
      platformCode: row.platformCode,
      oldPrice: toMoneyString(oldPrice),
      newPrice: toMoneyString(newPrice),
      clampedToMinimum,
    };
  });

  if (input.dryRun) {
    return { updated: 0, dryRun: true, changes };
  }

  await db.transaction(async (tx) =>
    withAudit(
      tx,
      {
        entityType: 'listing_bulk_price',
        action: 'execute',
        entityId: input.platformId ?? null,
        after: { count: changes.length, changes },
        context: ctx,
      },
      async (t) => {
        for (const change of changes) {
          await repo.updateListing(change.listingId, { price: change.newPrice }, t);
        }
      },
    ),
  );

  return { updated: changes.length, dryRun: false, changes };
}

/* ------------------------------------------------------- the channel matrix */

/**
 * Phase 5 acceptance: one variant on several platforms, each showing its own
 * margin against landed cost.
 *
 * The margin is BEFORE platform fees — fee rules arrive in phase 8, and until
 * then two channels at the same margin here are not equally profitable. Every
 * field carrying that number says "beforeFees" so the caller cannot mistake it
 * for contribution.
 */
export async function getChannelMatrix(
  variantId: number,
  quantity: number | undefined,
): Promise<ChannelMatrix> {
  const variant = await catalogRepo.findVariantById(variantId);
  if (!variant) throw new NotFoundError('Variant', variantId);

  const summary = await costingService.getVariantCostingSummary(variantId, { quantity });
  const rows = await repo.listListingsForVariant(variantId);

  const landedUnitCost = summary.landed?.landedUnitCost ?? null;
  const landedCostCurrency = summary.appliedCost?.currency ?? null;
  const cost = landedUnitCost === null ? null : new Decimal(landedUnitCost);

  const matrixRows: ChannelMatrixRow[] = rows.map((row) => {
    // Comparing a EUR price against a GBP cost would produce a confident,
    // meaningless number. Suppress it until currency conversion exists.
    const currencyMismatch =
      landedCostCurrency !== null && row.currency !== landedCostCurrency;

    const price = new Decimal(row.price);
    const canCompare = cost !== null && !currencyMismatch;

    const margin = canCompare ? price.minus(cost) : null;

    return {
      listingId: row.id,
      platformId: row.platformId,
      platformCode: row.platformCode,
      platformName: row.platformName,
      status: row.status,
      externalListingId: row.externalListingId,
      platformSku: row.platformSku,
      url: row.url,
      price: row.price,
      currency: row.currency,
      marginBeforeFees: margin === null ? null : toMoneyString(margin),
      marginPercentBeforeFees:
        margin === null || price.isZero() ? null : margin.dividedBy(price).times(100).toFixed(2),
      markupPercent:
        margin === null || cost === null || cost.isZero()
          ? null
          : margin.dividedBy(cost).times(100).toFixed(2),
      currencyMismatch,
    };
  });

  return {
    variantId,
    sku: variant.sku,
    productName: summary.productName,
    landedUnitCost,
    landedCostCurrency,
    weightedAverageUnitCost: summary.weightedAverageUnitCost,
    rows: matrixRows,
  };
}

/** Status labels used by the API surface; kept here so the router stays thin. */
export function isTerminalStatus(status: ListingStatus): boolean {
  return LISTING_TRANSITIONS[status].length === 0;
}

export type { DbOrTx };

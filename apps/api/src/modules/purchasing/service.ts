import type {
  CreateGoodsReceiptBody,
  CreatePurchaseOrderBody,
  CreateSupplierVariantBody,
  GoodsReceipt,
  GoodsReceiptQuery,
  Paginated,
  PoStatus,
  PurchaseOrder,
  PurchaseOrderLine,
  PurchaseOrderListItem,
  PurchaseOrderQuery,
  SupplierVariant,
  SupplierVariantQuery,
  UpdatePurchaseOrderBody,
  UpdateSupplierVariantBody,
} from '@inventory/shared';
import { PO_TRANSITIONS } from '@inventory/shared';
import { db, type DbOrTx, type Tx } from '../../db/client';
import type { purchaseOrders } from '../../db/schema/index';
import { withAudit, type AuditContext } from '../../lib/audit';
import {
  ConflictError,
  InvalidStateTransitionError,
  NotFoundError,
  ValidationError,
} from '../../lib/errors';
import { Decimal, sumMoney, toMoneyString } from '../../lib/money';
import * as catalogRepo from '../catalog/repo';
import * as costingRepo from '../costing/repo';
import { applyMovements, type StockMovement } from '../inventory/stock-movement.service';
import * as repo from './repo';

/**
 * Purchasing business rules.
 *
 * Every stock effect here is expressed as movements handed to applyMovements()
 * (hard rule 2). Issuing adds in_transit; receiving converts in_transit into
 * on_hand and moves the weighted average. This file never writes to stock_items
 * or stock_ledger itself.
 */

function nowSql(): string {
  return new Date().toISOString().slice(0, 23).replace('T', ' ');
}

function isDuplicateKey(err: unknown): boolean {
  return (err as { code?: string })?.code === 'ER_DUP_ENTRY';
}

function assertTransition(from: PoStatus, to: PoStatus): void {
  if (!PO_TRANSITIONS[from].includes(to)) {
    throw new InvalidStateTransitionError(from, to, 'Purchase order');
  }
}

/* ------------------------------------------------------- supplier variants */

function toSupplierVariant(
  row: Awaited<ReturnType<typeof repo.listSupplierVariants>>[number],
): SupplierVariant {
  return { ...row };
}

export async function listSupplierVariants(
  query: SupplierVariantQuery,
): Promise<SupplierVariant[]> {
  const rows = await repo.listSupplierVariants({
    supplierId: query.supplierId,
    variantId: query.variantId,
    includeArchived: query.includeArchived,
  });
  return rows.map(toSupplierVariant);
}

export async function createSupplierVariant(
  input: CreateSupplierVariantBody,
  ctx: AuditContext,
): Promise<SupplierVariant> {
  const id = await db
    .transaction(async (tx) => {
      const supplier = await costingRepo.findSupplierById(input.supplierId, tx);
      if (!supplier) throw new NotFoundError('Supplier', input.supplierId);
      if (supplier.isArchived) {
        throw new ValidationError('Cannot price against an archived supplier');
      }

      const variant = await catalogRepo.findVariantById(input.variantId, tx);
      if (!variant) throw new NotFoundError('Variant', input.variantId);
      if (variant.isArchived) {
        throw new ValidationError('Cannot source an archived variant');
      }

      return withAudit(
        tx,
        {
          entityType: 'supplier_variant',
          action: 'create',
          entityIdFrom: (newId: number) => newId,
          afterFrom: (newId: number) => ({ id: newId, ...input }),
          context: ctx,
        },
        async (t) => {
          if (input.isPreferred) await repo.clearPreferredSupplier(input.variantId, null, t);
          return repo.insertSupplierVariant(
            { ...input, unitPrice: toMoneyString(input.unitPrice) },
            t,
          );
        },
      );
    })
    .catch((err) => {
      if (isDuplicateKey(err)) {
        throw new ConflictError('That supplier already carries this variant');
      }
      throw err;
    });

  const rows = await repo.listSupplierVariants({
    supplierId: input.supplierId,
    variantId: input.variantId,
    includeArchived: true,
  });
  const created = rows.find((r) => r.id === id);
  if (!created) throw new NotFoundError('Supplier variant', id);
  return toSupplierVariant(created);
}

export async function updateSupplierVariant(
  id: number,
  input: UpdateSupplierVariantBody,
  ctx: AuditContext,
): Promise<SupplierVariant> {
  const existing = await repo.findSupplierVariantById(id);
  if (!existing) throw new NotFoundError('Supplier variant', id);

  await db.transaction(async (tx) =>
    withAudit(
      tx,
      {
        entityType: 'supplier_variant',
        action: 'update',
        entityId: id,
        before: existing,
        after: input,
        context: ctx,
      },
      async (t) => {
        if (input.isPreferred === true) {
          await repo.clearPreferredSupplier(existing.variantId, id, t);
        }
        await repo.updateSupplierVariant(
          id,
          {
            ...input,
            ...(input.unitPrice === undefined
              ? {}
              : { unitPrice: toMoneyString(input.unitPrice) }),
          },
          t,
        );
      },
    ),
  );

  const rows = await repo.listSupplierVariants({
    supplierId: existing.supplierId,
    variantId: existing.variantId,
    includeArchived: true,
  });
  return toSupplierVariant(rows.find((r) => r.id === id)!);
}

/* --------------------------------------------------------- purchase orders */

function lineTotal(qty: number, unitPrice: string): string {
  return toMoneyString(new Decimal(unitPrice).times(qty));
}

async function loadPurchaseOrder(id: number, tx: DbOrTx = db): Promise<PurchaseOrder> {
  const header = await repo.findPurchaseOrderById(id, tx);
  if (!header) throw new NotFoundError('Purchase order', id);

  const rawLines = await repo.listPoLines(id, tx);

  const lines: PurchaseOrderLine[] = rawLines.map((line) => ({
    id: line.id,
    variantId: line.variantId,
    sku: line.sku,
    productName: line.productName,
    qtyOrdered: line.qtyOrdered,
    qtyReceived: line.qtyReceived,
    qtyCancelled: line.qtyCancelled,
    qtyOutstanding: line.qtyOrdered - line.qtyReceived - line.qtyCancelled,
    unitPrice: line.unitPrice,
    lineTotal: lineTotal(line.qtyOrdered, line.unitPrice),
    notes: line.notes,
  }));

  return {
    id: header.po.id,
    poNumber: header.po.poNumber,
    supplierId: header.po.supplierId,
    supplierName: header.supplierName,
    warehouseId: header.po.warehouseId,
    warehouseCode: header.warehouseCode,
    status: header.po.status,
    currency: header.po.currency,
    expectedDate: header.po.expectedDate,
    reference: header.po.reference,
    notes: header.po.notes,
    issuedAt: header.po.issuedAt,
    closedAt: header.po.closedAt,
    cancelledAt: header.po.cancelledAt,
    cancelReason: header.po.cancelReason,
    createdAt: header.po.createdAt,
    lines,
    orderTotal: toMoneyString(sumMoney(lines.map((l) => l.lineTotal))),
    totalOrdered: lines.reduce((sum, l) => sum + l.qtyOrdered, 0),
    totalReceived: lines.reduce((sum, l) => sum + l.qtyReceived, 0),
    totalOutstanding: lines.reduce((sum, l) => sum + l.qtyOutstanding, 0),
  };
}

export async function getPurchaseOrder(id: number): Promise<PurchaseOrder> {
  return loadPurchaseOrder(id);
}

/** Resolves each line's price, falling back to the supplier's agreed price. */
async function resolveLines(
  supplierId: number,
  lines: CreatePurchaseOrderBody['lines'],
  tx: DbOrTx,
): Promise<{ variantId: number; qtyOrdered: number; unitPrice: string; notes: string | null }[]> {
  const seen = new Set<number>();
  const resolved: {
    variantId: number;
    qtyOrdered: number;
    unitPrice: string;
    notes: string | null;
  }[] = [];

  for (const line of lines) {
    if (seen.has(line.variantId)) {
      throw new ValidationError('Each variant may appear only once on a purchase order', {
        variantId: line.variantId,
      });
    }
    seen.add(line.variantId);

    const variant = await catalogRepo.findVariantById(line.variantId, tx);
    if (!variant) throw new NotFoundError('Variant', line.variantId);
    if (variant.isArchived) {
      throw new ValidationError('Cannot order an archived variant', { variantId: line.variantId });
    }

    let unitPrice = line.unitPrice;

    if (unitPrice === undefined) {
      const supplierVariant = await repo.findSupplierVariant(supplierId, line.variantId, tx);
      if (!supplierVariant) {
        throw new ValidationError(
          'No agreed price for this variant from this supplier — supply a unitPrice',
          { variantId: line.variantId, supplierId },
        );
      }
      unitPrice = supplierVariant.unitPrice;

      if (line.qtyOrdered < supplierVariant.moq) {
        throw new ValidationError(
          `Below the supplier's minimum order quantity of ${supplierVariant.moq}`,
          { variantId: line.variantId, moq: supplierVariant.moq, requested: line.qtyOrdered },
        );
      }
    }

    resolved.push({
      variantId: line.variantId,
      qtyOrdered: line.qtyOrdered,
      unitPrice: toMoneyString(unitPrice),
      notes: line.notes ?? null,
    });
  }

  return resolved;
}

export async function createPurchaseOrder(
  input: CreatePurchaseOrderBody,
  ctx: AuditContext,
): Promise<PurchaseOrder> {
  const id = await db.transaction(async (tx) => {
    const supplier = await costingRepo.findSupplierById(input.supplierId, tx);
    if (!supplier) throw new NotFoundError('Supplier', input.supplierId);
    if (supplier.isArchived) throw new ValidationError('Cannot order from an archived supplier');

    const warehouse = await catalogRepo.findWarehouseById(input.warehouseId, tx);
    if (!warehouse) throw new NotFoundError('Warehouse', input.warehouseId);
    if (warehouse.isArchived) {
      throw new ValidationError('Cannot receive into an archived warehouse');
    }

    const lines = await resolveLines(input.supplierId, input.lines, tx);

    const year = new Date().getUTCFullYear();
    const sequence = await repo.nextPoSequence(year, tx);
    const poNumber = `PO-${year}-${String(sequence).padStart(4, '0')}`;

    return withAudit(
      tx,
      {
        entityType: 'purchase_order',
        action: 'create',
        entityIdFrom: (newId: number) => newId,
        afterFrom: (newId: number) => ({ id: newId, poNumber, ...input }),
        context: ctx,
      },
      async (t) => {
        const poId = await repo.insertPurchaseOrder(
          {
            poNumber,
            supplierId: input.supplierId,
            warehouseId: input.warehouseId,
            currency: input.currency,
            expectedDate: input.expectedDate ?? null,
            reference: input.reference ?? null,
            notes: input.notes ?? null,
            createdBy: ctx.userId ?? null,
          },
          t,
        );

        await repo.insertPoLines(
          lines.map((line) => ({ ...line, purchaseOrderId: poId })),
          t,
        );

        return poId;
      },
    );
  });

  return loadPurchaseOrder(id);
}

export async function updatePurchaseOrder(
  id: number,
  input: UpdatePurchaseOrderBody,
  ctx: AuditContext,
): Promise<PurchaseOrder> {
  await db.transaction(async (tx) => {
    const po = await repo.lockPurchaseOrder(id, tx);
    if (!po) throw new NotFoundError('Purchase order', id);

    // Once issued, quantities are reflected in in_transit; editing them here
    // would desynchronise stock from the order.
    if (po.status !== 'draft') {
      throw new ValidationError('Only a draft purchase order can be edited', {
        status: po.status,
      });
    }

    const before = await loadPurchaseOrder(id, tx);

    const lines =
      input.lines === undefined ? null : await resolveLines(po.supplierId, input.lines, tx);

    if (input.warehouseId !== undefined) {
      const warehouse = await catalogRepo.findWarehouseById(input.warehouseId, tx);
      if (!warehouse) throw new NotFoundError('Warehouse', input.warehouseId);
      if (warehouse.isArchived) {
        throw new ValidationError('Cannot receive into an archived warehouse');
      }
    }

    await withAudit(
      tx,
      {
        entityType: 'purchase_order',
        action: 'update',
        entityId: id,
        before,
        after: input,
        context: ctx,
      },
      async (t) => {
        const values: Partial<typeof purchaseOrders.$inferInsert> = {};
        if (input.warehouseId !== undefined) values.warehouseId = input.warehouseId;
        if (input.currency !== undefined) values.currency = input.currency;
        if (input.expectedDate !== undefined) values.expectedDate = input.expectedDate ?? null;
        if (input.reference !== undefined) values.reference = input.reference ?? null;
        if (input.notes !== undefined) values.notes = input.notes ?? null;

        if (Object.keys(values).length > 0) await repo.updatePurchaseOrder(id, values, t);

        if (lines !== null) {
          await repo.deletePoLines(id, t);
          await repo.insertPoLines(
            lines.map((line) => ({ ...line, purchaseOrderId: id })),
            t,
          );
        }
      },
    );
  });

  return loadPurchaseOrder(id);
}

/**
 * Issuing a PO tells the system the goods are on their way: every outstanding
 * line increments in_transit. Nothing lands in on_hand until it is received.
 *
 * projected = on_hand - reserved + in_transit, so an issued PO immediately
 * improves the projected position without pretending the stock has arrived.
 */
export async function issuePurchaseOrder(
  id: number,
  ctx: AuditContext,
): Promise<PurchaseOrder> {
  await db.transaction(async (tx) => {
    const po = await repo.lockPurchaseOrder(id, tx);
    if (!po) throw new NotFoundError('Purchase order', id);

    assertTransition(po.status, 'issued');

    const lines = await repo.listPoLines(id, tx);
    if (lines.length === 0) {
      throw new ValidationError('Cannot issue a purchase order with no lines');
    }

    const movements: StockMovement[] = lines.map((line) => ({
      variantId: line.variantId,
      warehouseId: po.warehouseId,
      type: 'in_transit_add',
      inTransitDelta: line.qtyOrdered - line.qtyReceived - line.qtyCancelled,
      refType: 'purchase_order',
      refId: String(id),
      reason: `Issued ${po.poNumber}`,
    }));

    await withAudit(
      tx,
      {
        entityType: 'purchase_order',
        action: 'execute',
        entityId: id,
        before: { status: po.status },
        after: { status: 'issued', inTransitAdded: movements.length },
        context: ctx,
      },
      async (t) => {
        await applyMovements(t, movements, { userId: ctx.userId });
        await repo.updatePurchaseOrder(id, { status: 'issued', issuedAt: nowSql() }, t);
      },
    );
  });

  return loadPurchaseOrder(id);
}

/**
 * Cancelling releases whatever is still in transit. Already-received quantities
 * stay on hand — they physically arrived.
 */
export async function cancelPurchaseOrder(
  id: number,
  reason: string,
  ctx: AuditContext,
): Promise<PurchaseOrder> {
  await db.transaction(async (tx) => {
    const po = await repo.lockPurchaseOrder(id, tx);
    if (!po) throw new NotFoundError('Purchase order', id);

    assertTransition(po.status, 'cancelled');

    const lines = await repo.listPoLines(id, tx);

    const outstanding = lines
      .map((line) => ({
        line,
        qty: line.qtyOrdered - line.qtyReceived - line.qtyCancelled,
      }))
      .filter((entry) => entry.qty > 0);

    // A draft was never issued, so it has no in_transit to give back.
    const movements: StockMovement[] =
      po.status === 'draft'
        ? []
        : outstanding.map((entry) => ({
            variantId: entry.line.variantId,
            warehouseId: po.warehouseId,
            type: 'in_transit_remove',
            inTransitDelta: -entry.qty,
            refType: 'purchase_order',
            refId: String(id),
            reason: `Cancelled ${po.poNumber}: ${reason}`,
          }));

    await withAudit(
      tx,
      {
        entityType: 'purchase_order',
        action: 'execute',
        entityId: id,
        before: { status: po.status },
        after: { status: 'cancelled', reason, releasedInTransit: outstanding.length },
        context: ctx,
      },
      async (t) => {
        if (movements.length > 0) await applyMovements(t, movements, { userId: ctx.userId });

        for (const entry of outstanding) {
          await repo.updatePoLine(
            entry.line.id,
            { qtyCancelled: entry.line.qtyCancelled + entry.qty },
            t,
          );
        }

        await repo.updatePurchaseOrder(
          id,
          {
            status: 'cancelled',
            cancelledAt: nowSql(),
            cancelReason: reason,
            closedAt: nowSql(),
          },
          t,
        );
      },
    );
  });

  return loadPurchaseOrder(id);
}

/* ---------------------------------------------------------- goods receipts */

/** Derived from the lines, never set by hand. */
function deriveStatus(
  lines: { qtyOrdered: number; qtyReceived: number; qtyCancelled: number }[],
): PoStatus {
  const settled = lines.every(
    (line) => line.qtyReceived + line.qtyCancelled >= line.qtyOrdered,
  );
  if (settled) return 'received';

  const started = lines.some((line) => line.qtyReceived > 0);
  return started ? 'partially_received' : 'issued';
}

/**
 * Receiving against a PO. For each line, ONE movement both decrements in_transit
 * and increments on_hand, and because its type is `receipt` it also moves the
 * weighted average using the cost the units actually arrived at.
 *
 * Doing it as a single movement per line matters: in_transit and on_hand can
 * never be observed out of step, and the ledger row snapshots both.
 *
 * Partial receipts are the normal case — a line may be received across as many
 * deliveries as it takes, and the PO status follows from the line quantities.
 */
export async function createGoodsReceipt(
  purchaseOrderId: number,
  input: CreateGoodsReceiptBody,
  ctx: AuditContext,
): Promise<GoodsReceipt> {
  const receiptId = await db.transaction(async (tx) => {
    const po = await repo.lockPurchaseOrder(purchaseOrderId, tx);
    if (!po) throw new NotFoundError('Purchase order', purchaseOrderId);

    if (po.status !== 'issued' && po.status !== 'partially_received') {
      throw new ValidationError('Only an issued purchase order can receive goods', {
        status: po.status,
      });
    }

    const lines = await repo.listPoLines(purchaseOrderId, tx);
    const byId = new Map(lines.map((line) => [line.id, line]));

    const movements: StockMovement[] = [];
    const receiptLines: {
      poLineId: number;
      variantId: number;
      qty: number;
      unitCost: string;
    }[] = [];
    const updatedQuantities = new Map<number, number>();

    for (const input_line of input.lines) {
      const line = byId.get(input_line.poLineId);
      if (!line) {
        throw new ValidationError('That line does not belong to this purchase order', {
          poLineId: input_line.poLineId,
        });
      }

      const alreadyPlanned = updatedQuantities.get(line.id) ?? 0;
      const outstanding =
        line.qtyOrdered - line.qtyReceived - line.qtyCancelled - alreadyPlanned;

      if (input_line.qty > outstanding) {
        throw new ValidationError(
          `Cannot receive ${input_line.qty}; only ${outstanding} is still outstanding on that line`,
          { poLineId: line.id, outstanding, requested: input_line.qty },
        );
      }

      const unitCost = toMoneyString(input_line.unitCost ?? line.unitPrice);
      updatedQuantities.set(line.id, alreadyPlanned + input_line.qty);

      // One movement, three effects: in_transit down, on_hand up, average cost
      // recalculated. `receipt` is a cost-bearing type in applyMovements.
      movements.push({
        variantId: line.variantId,
        warehouseId: po.warehouseId,
        type: 'receipt',
        qtyDelta: input_line.qty,
        inTransitDelta: -input_line.qty,
        unitCost,
        refType: 'purchase_order',
        refId: String(purchaseOrderId),
        reason: `Received against ${po.poNumber}`,
      });

      receiptLines.push({
        poLineId: line.id,
        variantId: line.variantId,
        qty: input_line.qty,
        unitCost,
      });
    }

    const year = new Date().getUTCFullYear();
    const sequence = await repo.nextReceiptSequence(year, tx);
    const receiptNumber = `GR-${year}-${String(sequence).padStart(4, '0')}`;

    return withAudit(
      tx,
      {
        entityType: 'goods_receipt',
        action: 'create',
        entityIdFrom: (newId: number) => newId,
        afterFrom: (newId: number) => ({
          id: newId,
          receiptNumber,
          purchaseOrderId,
          lines: receiptLines,
        }),
        context: ctx,
      },
      async (t) => {
        const applied = await applyMovements(t, movements, { userId: ctx.userId });

        const newReceiptId = await repo.insertGoodsReceipt(
          {
            receiptNumber,
            purchaseOrderId,
            warehouseId: po.warehouseId,
            correlationId: applied.correlationId,
            supplierReference: input.supplierReference ?? null,
            notes: input.notes ?? null,
            receivedBy: ctx.userId ?? null,
          },
          t,
        );

        await repo.insertGoodsReceiptLines(
          receiptLines.map((line) => ({ ...line, goodsReceiptId: newReceiptId })),
          t,
        );

        // Update line quantities, then derive the PO status from them.
        const settled = lines.map((line) => {
          const received = updatedQuantities.get(line.id) ?? 0;
          return {
            ...line,
            qtyReceived: line.qtyReceived + received,
          };
        });

        for (const line of settled) {
          const receivedNow = updatedQuantities.get(line.id);
          if (receivedNow === undefined) continue;
          await repo.updatePoLine(line.id, { qtyReceived: line.qtyReceived }, t);
        }

        const status = deriveStatus(settled);
        await repo.updatePurchaseOrder(
          purchaseOrderId,
          { status, closedAt: status === 'received' ? nowSql() : null },
          t,
        );

        return newReceiptId;
      },
    );
  });

  return loadGoodsReceipt(receiptId);
}

async function loadGoodsReceipt(id: number, tx: DbOrTx = db): Promise<GoodsReceipt> {
  const header = await repo.findGoodsReceiptById(id, tx);
  if (!header) throw new NotFoundError('Goods receipt', id);

  const rawLines = await repo.listGoodsReceiptLines(id, tx);

  const lines = rawLines.map((line) => ({
    id: line.id,
    poLineId: line.poLineId,
    variantId: line.variantId,
    sku: line.sku,
    qty: line.qty,
    unitCost: line.unitCost,
    lineTotal: lineTotal(line.qty, line.unitCost),
  }));

  return {
    id: header.receipt.id,
    receiptNumber: header.receipt.receiptNumber,
    purchaseOrderId: header.receipt.purchaseOrderId,
    poNumber: header.poNumber,
    warehouseId: header.receipt.warehouseId,
    warehouseCode: header.warehouseCode,
    correlationId: header.receipt.correlationId,
    supplierReference: header.receipt.supplierReference,
    notes: header.receipt.notes,
    receivedBy: header.receipt.receivedBy,
    receivedByName: header.receivedByName,
    receivedAt: header.receipt.receivedAt,
    lines,
    receiptTotal: toMoneyString(sumMoney(lines.map((l) => l.lineTotal))),
  };
}

export async function getGoodsReceipt(id: number): Promise<GoodsReceipt> {
  return loadGoodsReceipt(id);
}

/* --------------------------------------------------------------- querying */

export async function listPurchaseOrders(
  query: PurchaseOrderQuery,
): Promise<Paginated<PurchaseOrderListItem>> {
  const { rows, total } = await repo.listPurchaseOrders({
    status: query.status,
    supplierId: query.supplierId,
    warehouseId: query.warehouseId,
    search: query.search,
    page: query.page,
    pageSize: query.pageSize,
    order: query.order,
  });

  const data = await Promise.all(
    rows.map(async (row) => {
      const full = await loadPurchaseOrder(row.po.id);
      const { lines: _lines, ...rest } = full;
      return rest;
    }),
  );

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

export async function listGoodsReceipts(
  query: GoodsReceiptQuery,
): Promise<Paginated<GoodsReceipt>> {
  const { ids, total } = await repo.listGoodsReceipts({
    purchaseOrderId: query.purchaseOrderId,
    warehouseId: query.warehouseId,
    page: query.page,
    pageSize: query.pageSize,
    order: query.order,
  });

  const data = await Promise.all(ids.map((id) => loadGoodsReceipt(id)));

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

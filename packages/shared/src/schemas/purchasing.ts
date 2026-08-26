import { z } from 'zod';
import { moneyString, paginationQuery } from './common';
import { isoDate } from './costing';

export const PO_STATUSES = [
  'draft',
  'issued',
  'partially_received',
  'received',
  'cancelled',
] as const;

export const poStatus = z.enum(PO_STATUSES);
export type PoStatus = z.infer<typeof poStatus>;

export const PO_STATUS_LABELS: Record<PoStatus, string> = {
  draft: 'Draft',
  issued: 'Issued',
  partially_received: 'Partially received',
  received: 'Received',
  cancelled: 'Cancelled',
};

/**
 * The permitted transitions. A PO only ever moves forward, except into
 * `cancelled`, which is reachable from anything still open.
 */
export const PO_TRANSITIONS: Record<PoStatus, readonly PoStatus[]> = {
  draft: ['issued', 'cancelled'],
  issued: ['partially_received', 'received', 'cancelled'],
  partially_received: ['partially_received', 'received', 'cancelled'],
  received: [],
  cancelled: [],
};

/* ------------------------------------------------------- supplier variants */

export const createSupplierVariantBody = z.object({
  supplierId: z.number().int().positive(),
  variantId: z.number().int().positive(),
  supplierSku: z.string().trim().max(100).nullish(),
  url: z.string().trim().url().max(1000).nullish(),
  unitPrice: moneyString,
  currency: z.string().trim().length(3).toUpperCase().default('GBP'),
  moq: z.number().int().positive().default(1),
  leadTimeDays: z.number().int().min(0).max(365).nullish(),
  isPreferred: z.boolean().default(false),
  notes: z.string().trim().max(1000).nullish(),
});
export type CreateSupplierVariantBody = z.infer<typeof createSupplierVariantBody>;

export const updateSupplierVariantBody = createSupplierVariantBody
  .omit({ supplierId: true, variantId: true })
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'no fields to update');
export type UpdateSupplierVariantBody = z.infer<typeof updateSupplierVariantBody>;

export const supplierVariant = z.object({
  id: z.number().int(),
  supplierId: z.number().int(),
  supplierName: z.string(),
  variantId: z.number().int(),
  sku: z.string(),
  productName: z.string(),
  supplierSku: z.string().nullable(),
  url: z.string().nullable(),
  unitPrice: moneyString,
  currency: z.string(),
  moq: z.number().int(),
  leadTimeDays: z.number().int().nullable(),
  isPreferred: z.boolean(),
  isArchived: z.boolean(),
  notes: z.string().nullable(),
});
export type SupplierVariant = z.infer<typeof supplierVariant>;

export const supplierVariantQuery = z.object({
  supplierId: z.coerce.number().int().positive().optional(),
  variantId: z.coerce.number().int().positive().optional(),
  includeArchived: z
    .union([z.boolean(), z.enum(['true', 'false'])])
    .default(false)
    .transform((v) => v === true || v === 'true'),
});
export type SupplierVariantQuery = z.infer<typeof supplierVariantQuery>;

/* --------------------------------------------------------- purchase orders */

export const poLineInput = z.object({
  variantId: z.number().int().positive(),
  qtyOrdered: z.number().int().positive(),
  /** Omit to take the supplier's agreed price for this variant. */
  unitPrice: moneyString.optional(),
  notes: z.string().trim().max(500).nullish(),
});
export type PoLineInput = z.infer<typeof poLineInput>;

export const createPurchaseOrderBody = z.object({
  supplierId: z.number().int().positive(),
  warehouseId: z.number().int().positive(),
  currency: z.string().trim().length(3).toUpperCase().default('GBP'),
  expectedDate: isoDate.nullish(),
  reference: z.string().trim().max(100).nullish(),
  notes: z.string().trim().max(2000).nullish(),
  lines: z.array(poLineInput).min(1).max(500),
});
export type CreatePurchaseOrderBody = z.infer<typeof createPurchaseOrderBody>;

/** Only a draft can be edited; supplied lines REPLACE the existing set. */
export const updatePurchaseOrderBody = z
  .object({
    warehouseId: z.number().int().positive().optional(),
    currency: z.string().trim().length(3).toUpperCase().optional(),
    expectedDate: isoDate.nullish(),
    reference: z.string().trim().max(100).nullish(),
    notes: z.string().trim().max(2000).nullish(),
    lines: z.array(poLineInput).min(1).max(500).optional(),
  })
  .refine((v) => Object.keys(v).length > 0, 'no fields to update');
export type UpdatePurchaseOrderBody = z.infer<typeof updatePurchaseOrderBody>;

export const cancelPurchaseOrderBody = z.object({
  reason: z.string().trim().min(3).max(500),
});
export type CancelPurchaseOrderBody = z.infer<typeof cancelPurchaseOrderBody>;

export const purchaseOrderLine = z.object({
  id: z.number().int(),
  variantId: z.number().int(),
  sku: z.string(),
  productName: z.string(),
  qtyOrdered: z.number().int(),
  qtyReceived: z.number().int(),
  qtyCancelled: z.number().int(),
  /** qtyOrdered - qtyReceived - qtyCancelled. What is still in transit. */
  qtyOutstanding: z.number().int(),
  unitPrice: moneyString,
  lineTotal: moneyString,
  notes: z.string().nullable(),
});
export type PurchaseOrderLine = z.infer<typeof purchaseOrderLine>;

export const purchaseOrder = z.object({
  id: z.number().int(),
  poNumber: z.string(),
  supplierId: z.number().int(),
  supplierName: z.string(),
  warehouseId: z.number().int(),
  warehouseCode: z.string(),
  status: poStatus,
  currency: z.string(),
  expectedDate: z.string().nullable(),
  reference: z.string().nullable(),
  notes: z.string().nullable(),
  issuedAt: z.string().nullable(),
  closedAt: z.string().nullable(),
  cancelledAt: z.string().nullable(),
  cancelReason: z.string().nullable(),
  createdAt: z.string(),
  lines: z.array(purchaseOrderLine),
  /** Sum of every line total. */
  orderTotal: moneyString,
  totalOrdered: z.number().int(),
  totalReceived: z.number().int(),
  totalOutstanding: z.number().int(),
});
export type PurchaseOrder = z.infer<typeof purchaseOrder>;

export const purchaseOrderListItem = purchaseOrder.omit({ lines: true });
export type PurchaseOrderListItem = z.infer<typeof purchaseOrderListItem>;

export const purchaseOrderQuery = paginationQuery.extend({
  status: poStatus.optional(),
  supplierId: z.coerce.number().int().positive().optional(),
  warehouseId: z.coerce.number().int().positive().optional(),
  search: z.string().trim().min(1).max(120).optional(),
});
export type PurchaseOrderQuery = z.infer<typeof purchaseOrderQuery>;

/* ---------------------------------------------------------- goods receipts */

export const goodsReceiptLineInput = z.object({
  poLineId: z.number().int().positive(),
  qty: z.number().int().positive(),
  /**
   * What the units actually cost on arrival. Defaults to the PO price; supply it
   * when the invoice differs, since this is what moves the moving average.
   */
  unitCost: moneyString.optional(),
});
export type GoodsReceiptLineInput = z.infer<typeof goodsReceiptLineInput>;

export const createGoodsReceiptBody = z.object({
  supplierReference: z.string().trim().max(100).nullish(),
  notes: z.string().trim().max(2000).nullish(),
  lines: z.array(goodsReceiptLineInput).min(1).max(500),
});
export type CreateGoodsReceiptBody = z.infer<typeof createGoodsReceiptBody>;

export const goodsReceiptLine = z.object({
  id: z.number().int(),
  poLineId: z.number().int().nullable(),
  variantId: z.number().int(),
  sku: z.string(),
  qty: z.number().int(),
  unitCost: moneyString,
  lineTotal: moneyString,
});
export type GoodsReceiptLine = z.infer<typeof goodsReceiptLine>;

export const goodsReceipt = z.object({
  id: z.number().int(),
  receiptNumber: z.string(),
  purchaseOrderId: z.number().int().nullable(),
  poNumber: z.string().nullable(),
  warehouseId: z.number().int(),
  warehouseCode: z.string(),
  /** Links every stock_ledger row this receipt produced. */
  correlationId: z.string(),
  supplierReference: z.string().nullable(),
  notes: z.string().nullable(),
  receivedBy: z.number().int().nullable(),
  receivedByName: z.string().nullable(),
  receivedAt: z.string(),
  lines: z.array(goodsReceiptLine),
  receiptTotal: moneyString,
});
export type GoodsReceipt = z.infer<typeof goodsReceipt>;

export const goodsReceiptQuery = paginationQuery.extend({
  purchaseOrderId: z.coerce.number().int().positive().optional(),
  warehouseId: z.coerce.number().int().positive().optional(),
});
export type GoodsReceiptQuery = z.infer<typeof goodsReceiptQuery>;

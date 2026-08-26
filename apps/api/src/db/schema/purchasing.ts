import {
  boolean,
  date,
  index,
  int,
  mysqlEnum,
  mysqlTable,
  timestamp,
  uniqueIndex,
  varchar,
} from 'drizzle-orm/mysql-core';
import { relations } from 'drizzle-orm';
import { createdAt, money, updatedAt } from './columns';
import { productVariants, warehouses } from './catalog';
import { suppliers } from './suppliers';
import { users } from './auth';

/**
 * draft              nothing has moved; freely editable
 * issued             sent to the supplier; in_transit reflects the full order
 * partially_received some lines received; in_transit holds the remainder
 * received           everything ordered has arrived or been cancelled
 * cancelled          abandoned; any remaining in_transit released
 */
export const PO_STATUSES = [
  'draft',
  'issued',
  'partially_received',
  'received',
  'cancelled',
] as const;

/** What a supplier charges for a variant, and the terms attached to it. */
export const supplierVariants = mysqlTable(
  'supplier_variants',
  {
    id: int('id').autoincrement().primaryKey(),
    supplierId: int('supplier_id')
      .notNull()
      .references(() => suppliers.id, { onDelete: 'restrict' }),
    variantId: int('variant_id')
      .notNull()
      .references(() => productVariants.id, { onDelete: 'restrict' }),
    supplierSku: varchar('supplier_sku', { length: 100 }),
    url: varchar('url', { length: 1000 }),
    unitPrice: money('unit_price').notNull(),
    currency: varchar('currency', { length: 3 }).notNull().default('GBP'),
    /** Minimum order quantity the supplier will accept. */
    moq: int('moq').notNull().default(1),
    /** Overrides the supplier's default lead time for this variant. */
    leadTimeDays: int('lead_time_days'),
    /** The default source when several suppliers carry the same variant. */
    isPreferred: boolean('is_preferred').notNull().default(false),
    isArchived: boolean('is_archived').notNull().default(false),
    notes: varchar('notes', { length: 1000 }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('supplier_variants_pair_uq').on(t.supplierId, t.variantId),
    index('supplier_variants_variant_idx').on(t.variantId),
    index('supplier_variants_supplier_idx').on(t.supplierId),
  ],
);

/**
 * A purchase order. Quantities live on the lines; this row carries the header
 * and the status derived from them.
 *
 * Issuing increments in_transit for every line. Receiving decrements in_transit
 * and increments on_hand. Both go through applyMovements() — nothing here writes
 * to stock tables (hard rule 2).
 */
export const purchaseOrders = mysqlTable(
  'purchase_orders',
  {
    id: int('id').autoincrement().primaryKey(),
    poNumber: varchar('po_number', { length: 32 }).notNull(),
    supplierId: int('supplier_id')
      .notNull()
      .references(() => suppliers.id, { onDelete: 'restrict' }),
    /** Where the goods are expected to land. */
    warehouseId: int('warehouse_id')
      .notNull()
      .references(() => warehouses.id, { onDelete: 'restrict' }),
    status: mysqlEnum('status', PO_STATUSES).notNull().default('draft'),
    currency: varchar('currency', { length: 3 }).notNull().default('GBP'),
    expectedDate: date('expected_date', { mode: 'string' }),
    reference: varchar('reference', { length: 100 }),
    notes: varchar('notes', { length: 2000 }),
    issuedAt: timestamp('issued_at', { mode: 'string', fsp: 3 }),
    closedAt: timestamp('closed_at', { mode: 'string', fsp: 3 }),
    cancelledAt: timestamp('cancelled_at', { mode: 'string', fsp: 3 }),
    cancelReason: varchar('cancel_reason', { length: 500 }),
    createdBy: int('created_by').references(() => users.id, { onDelete: 'restrict' }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('purchase_orders_number_uq').on(t.poNumber),
    index('purchase_orders_supplier_idx').on(t.supplierId),
    index('purchase_orders_status_idx').on(t.status),
    index('purchase_orders_warehouse_idx').on(t.warehouseId),
  ],
);

/**
 * qty_ordered is what was asked for; qty_received and qty_cancelled account for
 * it. The outstanding quantity — what is still in transit — is
 * qty_ordered - qty_received - qty_cancelled, and it may never go negative.
 */
export const poLines = mysqlTable(
  'po_lines',
  {
    id: int('id').autoincrement().primaryKey(),
    purchaseOrderId: int('purchase_order_id')
      .notNull()
      .references(() => purchaseOrders.id, { onDelete: 'restrict' }),
    variantId: int('variant_id')
      .notNull()
      .references(() => productVariants.id, { onDelete: 'restrict' }),
    qtyOrdered: int('qty_ordered').notNull(),
    qtyReceived: int('qty_received').notNull().default(0),
    qtyCancelled: int('qty_cancelled').notNull().default(0),
    /** Agreed price per unit; the basis of the moving average on receipt. */
    unitPrice: money('unit_price').notNull(),
    notes: varchar('notes', { length: 500 }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('po_lines_variant_uq').on(t.purchaseOrderId, t.variantId),
    index('po_lines_po_idx').on(t.purchaseOrderId),
    index('po_lines_variant_idx').on(t.variantId),
  ],
);

/**
 * A delivery. `purchase_order_id` is nullable so a receipt can exist without a
 * PO — the phase 2 manual receiving path stays valid.
 */
export const goodsReceipts = mysqlTable(
  'goods_receipts',
  {
    id: int('id').autoincrement().primaryKey(),
    receiptNumber: varchar('receipt_number', { length: 32 }).notNull(),
    purchaseOrderId: int('purchase_order_id').references(() => purchaseOrders.id, {
      onDelete: 'restrict',
    }),
    warehouseId: int('warehouse_id')
      .notNull()
      .references(() => warehouses.id, { onDelete: 'restrict' }),
    /** Ties every stock_ledger row written by this receipt back to it. */
    correlationId: varchar('correlation_id', { length: 36 }).notNull(),
    supplierReference: varchar('supplier_reference', { length: 100 }),
    notes: varchar('notes', { length: 2000 }),
    receivedBy: int('received_by').references(() => users.id, { onDelete: 'restrict' }),
    receivedAt: createdAt(),
  },
  (t) => [
    uniqueIndex('goods_receipts_number_uq').on(t.receiptNumber),
    index('goods_receipts_po_idx').on(t.purchaseOrderId),
    index('goods_receipts_correlation_idx').on(t.correlationId),
  ],
);

export const goodsReceiptLines = mysqlTable(
  'goods_receipt_lines',
  {
    id: int('id').autoincrement().primaryKey(),
    goodsReceiptId: int('goods_receipt_id')
      .notNull()
      .references(() => goodsReceipts.id, { onDelete: 'restrict' }),
    poLineId: int('po_line_id').references(() => poLines.id, { onDelete: 'restrict' }),
    variantId: int('variant_id')
      .notNull()
      .references(() => productVariants.id, { onDelete: 'restrict' }),
    qty: int('qty').notNull(),
    /** What the units actually cost on arrival — may differ from the PO price. */
    unitCost: money('unit_cost').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    index('goods_receipt_lines_receipt_idx').on(t.goodsReceiptId),
    index('goods_receipt_lines_po_line_idx').on(t.poLineId),
    index('goods_receipt_lines_variant_idx').on(t.variantId),
  ],
);

export const purchaseOrdersRelations = relations(purchaseOrders, ({ one, many }) => ({
  supplier: one(suppliers, {
    fields: [purchaseOrders.supplierId],
    references: [suppliers.id],
  }),
  warehouse: one(warehouses, {
    fields: [purchaseOrders.warehouseId],
    references: [warehouses.id],
  }),
  lines: many(poLines),
  receipts: many(goodsReceipts),
}));

export const poLinesRelations = relations(poLines, ({ one, many }) => ({
  purchaseOrder: one(purchaseOrders, {
    fields: [poLines.purchaseOrderId],
    references: [purchaseOrders.id],
  }),
  variant: one(productVariants, {
    fields: [poLines.variantId],
    references: [productVariants.id],
  }),
  receiptLines: many(goodsReceiptLines),
}));

export const goodsReceiptsRelations = relations(goodsReceipts, ({ one, many }) => ({
  purchaseOrder: one(purchaseOrders, {
    fields: [goodsReceipts.purchaseOrderId],
    references: [purchaseOrders.id],
  }),
  warehouse: one(warehouses, {
    fields: [goodsReceipts.warehouseId],
    references: [warehouses.id],
  }),
  lines: many(goodsReceiptLines),
}));

export const goodsReceiptLinesRelations = relations(goodsReceiptLines, ({ one }) => ({
  receipt: one(goodsReceipts, {
    fields: [goodsReceiptLines.goodsReceiptId],
    references: [goodsReceipts.id],
  }),
  poLine: one(poLines, { fields: [goodsReceiptLines.poLineId], references: [poLines.id] }),
}));

export const supplierVariantsRelations = relations(supplierVariants, ({ one }) => ({
  supplier: one(suppliers, {
    fields: [supplierVariants.supplierId],
    references: [suppliers.id],
  }),
  variant: one(productVariants, {
    fields: [supplierVariants.variantId],
    references: [productVariants.id],
  }),
}));

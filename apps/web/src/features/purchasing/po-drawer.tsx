import { useState } from 'react';
import { toast } from 'sonner';
import { PO_STATUS_LABELS, type PoStatus } from '@inventory/shared';
import { ApiError } from '@/lib/api-client';
import { Badge, Button, Drawer, Input } from '@/components/ui/primitives';
import {
  useCancelPurchaseOrder,
  useGoodsReceipts,
  useIssuePurchaseOrder,
  usePurchaseOrder,
  useReceiveGoods,
} from './api';

const STATUS_TONE: Record<PoStatus, 'neutral' | 'muted' | 'warning'> = {
  draft: 'muted',
  issued: 'neutral',
  partially_received: 'neutral',
  received: 'muted',
  cancelled: 'warning',
};

/**
 * Purchase order detail with the two stock-moving actions.
 *
 * Issue    adds the outstanding quantity to in_transit
 * Receive  converts in_transit into on_hand and moves the average cost
 *
 * Both run server-side through applyMovements; this panel only collects input.
 */
export function PurchaseOrderDrawer({
  purchaseOrderId,
  onClose,
}: {
  purchaseOrderId: number | null;
  onClose: () => void;
}) {
  const { data: po, isLoading } = usePurchaseOrder(purchaseOrderId);
  const { data: receipts } = useGoodsReceipts(purchaseOrderId);
  const issue = useIssuePurchaseOrder();
  const cancel = useCancelPurchaseOrder();
  const receive = useReceiveGoods();

  /** Quantity typed against each PO line id, for the next delivery. */
  const [quantities, setQuantities] = useState<Record<number, string>>({});
  const [supplierReference, setSupplierReference] = useState('');

  const canIssue = po?.status === 'draft';
  const canReceive = po?.status === 'issued' || po?.status === 'partially_received';
  const canCancel = po !== undefined && po?.status !== 'received' && po?.status !== 'cancelled';

  async function onIssue() {
    if (!po) return;
    try {
      await issue.mutateAsync(po.id);
      toast.success(`${po.poNumber} issued — ${po.totalOutstanding} units now in transit`);
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : 'Could not issue the order');
    }
  }

  async function onCancel() {
    if (!po) return;
    const reason = window.prompt('Why is this order being cancelled?');
    if (!reason) return;
    try {
      await cancel.mutateAsync({ id: po.id, reason });
      toast.success('Order cancelled and remaining in-transit stock released');
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : 'Could not cancel the order');
    }
  }

  async function onReceive() {
    if (!po) return;

    const lines = Object.entries(quantities)
      .map(([poLineId, value]) => ({ poLineId: Number(poLineId), qty: Number(value) }))
      .filter((line) => Number.isInteger(line.qty) && line.qty > 0);

    if (lines.length === 0) {
      toast.error('Enter a quantity to receive on at least one line');
      return;
    }

    try {
      const result = await receive.mutateAsync({
        id: po.id,
        body: { lines, supplierReference: supplierReference || null },
      });
      toast.success(`${result.receiptNumber} booked in`);
      setQuantities({});
      setSupplierReference('');
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : 'Could not book the delivery in');
    }
  }

  return (
    <Drawer
      open={purchaseOrderId !== null}
      onClose={onClose}
      title={po?.poNumber ?? 'Purchase order'}
      subtitle={po ? `${po.supplierName} · into ${po.warehouseCode}` : undefined}
    >
      {isLoading && <p className="text-sm text-muted-foreground">Loading…</p>}

      {po && (
        <div className="space-y-5">
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone={STATUS_TONE[po.status]}>{PO_STATUS_LABELS[po.status]}</Badge>
            {po.expectedDate && (
              <span className="text-xs text-muted-foreground">
                expected {po.expectedDate}
              </span>
            )}
            {po.reference && (
              <span className="text-xs text-muted-foreground">ref {po.reference}</span>
            )}
          </div>

          <dl className="flex flex-wrap gap-x-8 gap-y-2 text-sm">
            <div>
              <dt className="text-xs text-muted-foreground">Ordered</dt>
              <dd className="tabular-nums">{po.totalOrdered}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">Received</dt>
              <dd className="tabular-nums">{po.totalReceived}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">In transit</dt>
              <dd className="tabular-nums">{po.totalOutstanding}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">Order total</dt>
              <dd className="tabular-nums">
                {po.orderTotal} {po.currency}
              </dd>
            </div>
          </dl>

          <table className="w-full border-collapse text-sm">
            <thead className="text-xs text-muted-foreground">
              <tr className="border-b border-border">
                <th className="py-1.5 text-left font-medium">SKU</th>
                <th className="py-1.5 text-right font-medium">Ordered</th>
                <th className="py-1.5 text-right font-medium">Received</th>
                <th className="py-1.5 text-right font-medium">Outstanding</th>
                <th className="py-1.5 text-right font-medium">Unit price</th>
                {canReceive && <th className="py-1.5 text-right font-medium">Receive now</th>}
              </tr>
            </thead>
            <tbody>
              {po.lines.map((line) => (
                <tr key={line.id} className="border-b border-border">
                  <td className="py-1.5">
                    <span className="font-mono text-xs">{line.sku}</span>
                    <p className="text-xs text-muted-foreground">{line.productName}</p>
                  </td>
                  <td className="py-1.5 text-right tabular-nums">{line.qtyOrdered}</td>
                  <td className="py-1.5 text-right tabular-nums">{line.qtyReceived}</td>
                  <td className="py-1.5 text-right font-medium tabular-nums">
                    {line.qtyOutstanding}
                  </td>
                  <td className="py-1.5 text-right tabular-nums">{line.unitPrice}</td>
                  {canReceive && (
                    <td className="py-1.5 text-right">
                      <Input
                        type="number"
                        min={0}
                        max={line.qtyOutstanding}
                        value={quantities[line.id] ?? ''}
                        disabled={line.qtyOutstanding === 0}
                        placeholder="0"
                        onChange={(event) =>
                          setQuantities((current) => ({
                            ...current,
                            [line.id]: event.target.value,
                          }))
                        }
                        className="w-24 text-right"
                      />
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>

          {canReceive && (
            <div className="space-y-3 rounded-[var(--radius)] border border-border p-4">
              <h3 className="text-sm font-medium">Book in a delivery</h3>
              <p className="text-xs text-muted-foreground">
                Received quantities move from in transit to on hand and update the moving
                average cost. Partial deliveries are fine — receive again when the rest arrives.
              </p>
              <label className="block space-y-1 text-sm">
                <span className="text-xs text-muted-foreground">
                  Supplier reference (optional)
                </span>
                <Input
                  value={supplierReference}
                  onChange={(event) => setSupplierReference(event.target.value)}
                  placeholder="Delivery note number"
                />
              </label>
              <Button variant="primary" disabled={receive.isPending} onClick={() => void onReceive()}>
                {receive.isPending ? 'Booking in…' : 'Book in'}
              </Button>
            </div>
          )}

          <div className="flex gap-2">
            {canIssue && (
              <Button variant="primary" disabled={issue.isPending} onClick={() => void onIssue()}>
                {issue.isPending ? 'Issuing…' : 'Issue order'}
              </Button>
            )}
            {canCancel && (
              <Button disabled={cancel.isPending} onClick={() => void onCancel()}>
                Cancel order
              </Button>
            )}
          </div>

          {po.cancelReason && (
            <p className="text-sm text-destructive">Cancelled: {po.cancelReason}</p>
          )}

          {receipts && receipts.data.length > 0 && (
            <section className="space-y-2">
              <h3 className="text-sm font-medium">Deliveries</h3>
              <ul className="space-y-1.5 text-sm">
                {receipts.data.map((receipt) => (
                  <li
                    key={receipt.id}
                    className="flex items-center justify-between rounded-md border border-border px-3 py-2"
                  >
                    <div>
                      <span className="font-mono text-xs">{receipt.receiptNumber}</span>
                      <p className="text-xs text-muted-foreground">
                        {receipt.lines.reduce((sum, l) => sum + l.qty, 0)} units ·{' '}
                        {receipt.receivedByName ?? 'unknown'} · {receipt.receivedAt}
                        {receipt.supplierReference ? ` · ${receipt.supplierReference}` : ''}
                      </p>
                    </div>
                    <span className="tabular-nums">{receipt.receiptTotal}</span>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
      )}
    </Drawer>
  );
}

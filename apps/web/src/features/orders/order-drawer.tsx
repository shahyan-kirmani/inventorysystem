import { useState } from 'react';
import { toast } from 'sonner';
import {
  ORDER_STATUS_LABELS,
  RETURN_CONDITION_LABELS,
  type OrderStatus,
  type ReturnCondition,
} from '@inventory/shared';
import { ApiError } from '@/lib/api-client';
import { Badge, Button, Drawer, Input, Select } from '@/components/ui/primitives';
import {
  useCancelOrder,
  useComputeFees,
  useConfirmOrder,
  useCreateReturn,
  useDispatchOrder,
  useOrder,
  useOrderPayout,
  useReturns,
  useShipments,
} from './api';

const STATUS_TONE: Record<OrderStatus, 'neutral' | 'muted' | 'warning'> = {
  draft: 'muted',
  confirmed: 'neutral',
  partially_dispatched: 'neutral',
  dispatched: 'neutral',
  delivered: 'muted',
  partially_returned: 'warning',
  returned: 'warning',
  cancelled: 'warning',
};

/**
 * Order detail with every lifecycle action.
 *
 * Confirm reserves, dispatch converts a reservation into a sale and snapshots
 * COGS, and a return brings units back. All of it runs server-side through
 * applyMovements; this panel only collects the quantities.
 */
export function OrderDrawer({
  orderId,
  onClose,
}: {
  orderId: number | null;
  onClose: () => void;
}) {
  const { data: order, isLoading } = useOrder(orderId);
  const { data: payout } = useOrderPayout(orderId);
  const { data: shipments } = useShipments(orderId);
  const { data: returns } = useReturns(orderId);

  const confirm = useConfirmOrder();
  const cancel = useCancelOrder();
  const dispatch = useDispatchOrder();
  const createReturn = useCreateReturn();
  const computeFees = useComputeFees();

  const [dispatchQty, setDispatchQty] = useState<Record<number, string>>({});
  const [returnQty, setReturnQty] = useState<Record<number, string>>({});
  const [returnCondition, setReturnCondition] = useState<ReturnCondition>('sellable');

  const canConfirm = order?.status === 'draft';
  const canDispatch = order?.status === 'confirmed' || order?.status === 'partially_dispatched';
  const canReturn =
    order !== undefined &&
    (['dispatched', 'delivered', 'partially_returned'] as OrderStatus[]).includes(
      order?.status as OrderStatus,
    );
  const canCancel =
    order !== undefined &&
    (['draft', 'confirmed', 'partially_dispatched'] as OrderStatus[]).includes(
      order?.status as OrderStatus,
    );

  async function run(action: () => Promise<unknown>, success: string) {
    try {
      await action();
      toast.success(success);
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : 'That did not work');
    }
  }

  function collect(source: Record<number, string>) {
    return Object.entries(source)
      .map(([id, value]) => ({ id: Number(id), qty: Number(value) }))
      .filter((entry) => Number.isInteger(entry.qty) && entry.qty > 0);
  }

  return (
    <Drawer
      open={orderId !== null}
      onClose={onClose}
      title={order?.orderNumber ?? 'Order'}
      subtitle={order ? `${order.platformName} · ${order.warehouseCode}` : undefined}
    >
      {isLoading && <p className="text-sm text-muted-foreground">Loading…</p>}

      {order && (
        <div className="space-y-6">
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone={STATUS_TONE[order.status]}>{ORDER_STATUS_LABELS[order.status]}</Badge>
            {order.externalOrderId && (
              <span className="font-mono text-xs text-muted-foreground">
                {order.externalOrderId}
              </span>
            )}
            {order.customerName && (
              <span className="text-xs text-muted-foreground">{order.customerName}</span>
            )}
          </div>

          <table className="w-full border-collapse text-sm">
            <thead className="text-xs text-muted-foreground">
              <tr className="border-b border-border">
                <th className="py-1.5 text-left font-medium">SKU</th>
                <th className="py-1.5 text-right font-medium">Ord</th>
                <th className="py-1.5 text-right font-medium">Res</th>
                <th className="py-1.5 text-right font-medium">Disp</th>
                <th className="py-1.5 text-right font-medium">Ret</th>
                <th className="py-1.5 text-right font-medium">Price</th>
                <th className="py-1.5 text-right font-medium">COGS</th>
                {(canDispatch || canReturn) && (
                  <th className="py-1.5 text-right font-medium">
                    {canDispatch ? 'Ship' : 'Return'}
                  </th>
                )}
              </tr>
            </thead>
            <tbody>
              {order.lines.map((line) => (
                <tr key={line.id} className="border-b border-border">
                  <td className="py-1.5">
                    <span className="font-mono text-xs">{line.sku}</span>
                    <p className="text-xs text-muted-foreground">{line.productName}</p>
                  </td>
                  <td className="py-1.5 text-right tabular-nums">{line.qtyOrdered}</td>
                  <td className="py-1.5 text-right tabular-nums text-muted-foreground">
                    {line.qtyReserved}
                  </td>
                  <td className="py-1.5 text-right tabular-nums">{line.qtyDispatched}</td>
                  <td className="py-1.5 text-right tabular-nums text-muted-foreground">
                    {line.qtyReturned}
                  </td>
                  <td className="py-1.5 text-right tabular-nums">{line.unitPrice}</td>
                  <td className="py-1.5 text-right tabular-nums text-muted-foreground">
                    {line.cogsUnit ?? '—'}
                  </td>
                  {(canDispatch || canReturn) && (
                    <td className="py-1.5 text-right">
                      <Input
                        type="number"
                        min={0}
                        max={canDispatch ? line.qtyOutstanding : line.qtyDispatched - line.qtyReturned}
                        value={
                          canDispatch ? (dispatchQty[line.id] ?? '') : (returnQty[line.id] ?? '')
                        }
                        onChange={(event) =>
                          canDispatch
                            ? setDispatchQty((c) => ({ ...c, [line.id]: event.target.value }))
                            : setReturnQty((c) => ({ ...c, [line.id]: event.target.value }))
                        }
                        placeholder="0"
                        className="w-20 text-right"
                      />
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>

          <div className="flex flex-wrap gap-2">
            {canConfirm && (
              <Button
                variant="primary"
                disabled={confirm.isPending}
                onClick={() =>
                  void run(() => confirm.mutateAsync(order.id), 'Confirmed and stock reserved')
                }
              >
                Confirm and reserve
              </Button>
            )}

            {canDispatch && (
              <Button
                variant="primary"
                disabled={dispatch.isPending}
                onClick={() => {
                  const lines = collect(dispatchQty).map((entry) => ({
                    orderLineId: entry.id,
                    qty: entry.qty,
                  }));
                  if (lines.length === 0) {
                    toast.error('Enter a quantity to dispatch');
                    return;
                  }
                  void run(async () => {
                    await dispatch.mutateAsync({ id: order.id, body: { lines } });
                    setDispatchQty({});
                  }, 'Dispatched');
                }}
              >
                Dispatch
              </Button>
            )}

            {canReturn && (
              <>
                <Select
                  value={returnCondition}
                  onChange={(event) =>
                    setReturnCondition(event.target.value as ReturnCondition)
                  }
                >
                  {(Object.keys(RETURN_CONDITION_LABELS) as ReturnCondition[]).map((value) => (
                    <option key={value} value={value}>
                      {RETURN_CONDITION_LABELS[value]}
                    </option>
                  ))}
                </Select>
                <Button
                  disabled={createReturn.isPending}
                  onClick={() => {
                    const lines = collect(returnQty).map((entry) => ({
                      orderLineId: entry.id,
                      qty: entry.qty,
                      condition: returnCondition,
                    }));
                    if (lines.length === 0) {
                      toast.error('Enter a quantity to return');
                      return;
                    }
                    const reason = window.prompt('Why is this coming back?');
                    if (!reason) return;
                    void run(async () => {
                      await createReturn.mutateAsync({
                        id: order.id,
                        body: { reason, lines },
                      });
                      setReturnQty({});
                    }, 'Return booked in');
                  }}
                >
                  Book return
                </Button>
              </>
            )}

            {canCancel && (
              <Button
                disabled={cancel.isPending}
                onClick={() => {
                  const reason = window.prompt('Why is this order being cancelled?');
                  if (!reason) return;
                  void run(
                    () => cancel.mutateAsync({ id: order.id, reason }),
                    'Cancelled and reservations released',
                  );
                }}
              >
                Cancel order
              </Button>
            )}
          </div>

          {/* ------------------------------------------------------- payout */}
          <section className="space-y-2 rounded-[var(--radius)] border border-border p-4">
            <div className="flex items-center justify-between gap-3">
              <h3 className="text-sm font-semibold">Estimated payout</h3>
              {!payout?.feesComputed && (
                <Button
                  disabled={computeFees.isPending}
                  onClick={() =>
                    void run(() => computeFees.mutateAsync(order.id), 'Fees computed and frozen')
                  }
                >
                  Compute fees
                </Button>
              )}
            </div>

            {!payout?.feesComputed ? (
              <p className="text-xs text-muted-foreground">
                Fees have not been computed for this order yet. Once computed they are frozen —
                editing a rule later will not change them.
              </p>
            ) : (
              <table className="w-full border-collapse text-sm">
                <tbody>
                  <tr className="border-b border-border">
                    <td className="py-1.5">Order gross</td>
                    <td className="py-1.5 text-right tabular-nums">{payout.orderGross}</td>
                  </tr>
                  {payout.discounts !== '0.0000' && (
                    <tr className="border-b border-border">
                      <td className="py-1.5">Discounts</td>
                      <td className="py-1.5 text-right tabular-nums">-{payout.discounts}</td>
                    </tr>
                  )}
                  {payout.shippingCharged !== '0.0000' && (
                    <tr className="border-b border-border">
                      <td className="py-1.5">Shipping charged</td>
                      <td className="py-1.5 text-right tabular-nums">
                        +{payout.shippingCharged}
                      </td>
                    </tr>
                  )}
                  {payout.fees.map((fee) => (
                    <tr key={fee.id} className="border-b border-border">
                      <td className="py-1.5">
                        {fee.feeName}
                        <span className="ml-1 text-xs text-muted-foreground">
                          on {fee.basisAmount}
                        </span>
                      </td>
                      <td className="py-1.5 text-right tabular-nums text-destructive">
                        -{fee.amount}
                      </td>
                    </tr>
                  ))}
                  <tr className="border-b border-border font-medium">
                    <td className="py-1.5">Estimated settlement</td>
                    <td className="py-1.5 text-right tabular-nums">
                      {payout.estimatedSettlement}
                    </td>
                  </tr>
                  <tr className="border-b border-border">
                    <td className="py-1.5">COGS (snapshotted)</td>
                    <td className="py-1.5 text-right tabular-nums">-{payout.totalCogs}</td>
                  </tr>
                  <tr className="font-semibold">
                    <td className="py-2">Estimated contribution</td>
                    <td className="py-2 text-right tabular-nums">
                      {payout.estimatedContribution}
                    </td>
                  </tr>
                </tbody>
              </table>
            )}
          </section>

          {shipments && shipments.data.length > 0 && (
            <section className="space-y-2">
              <h3 className="text-sm font-semibold">Shipments</h3>
              <ul className="space-y-1.5 text-sm">
                {shipments.data.map((shipment) => (
                  <li
                    key={shipment.id}
                    className="rounded-md border border-border px-3 py-2 text-xs"
                  >
                    <span className="font-mono">{shipment.shipmentNumber}</span> ·{' '}
                    {shipment.totalQty} units · {shipment.carrier ?? 'no carrier'}{' '}
                    {shipment.trackingNumber ?? ''} · COGS {shipment.totalCogs}
                  </li>
                ))}
              </ul>
            </section>
          )}

          {returns && returns.data.length > 0 && (
            <section className="space-y-2">
              <h3 className="text-sm font-semibold">Returns</h3>
              <ul className="space-y-1.5 text-sm">
                {returns.data.map((record) => (
                  <li
                    key={record.id}
                    className="rounded-md border border-border px-3 py-2 text-xs"
                  >
                    <span className="font-mono">{record.rmaNumber}</span> · {record.totalQty}{' '}
                    units ({record.totalRestocked} restocked) · refunded {record.refundAmount} ·{' '}
                    {record.reason}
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

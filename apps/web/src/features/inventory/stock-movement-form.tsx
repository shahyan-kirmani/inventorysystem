import { useEffect, useState } from 'react';
import { Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import type { VariantSearchRow } from '@inventory/shared';
import { ApiError } from '@/lib/api-client';
import { Button, Drawer, Input, Select } from '@/components/ui/primitives';
import { VariantPicker } from '@/features/catalog/variant-picker';
import { useWarehouses } from '@/features/catalog/api';
import { useCreateAdjustment, useCreateReceipt, useCreateTransfer } from './api';

/**
 * Manual stock movements: receive, adjust, transfer.
 *
 * All three end up in applyMovements() on the server, so all three write ledger
 * rows and none of them can drive on-hand negative. The distinction the form
 * has to make plain is what each does to *cost*:
 *
 *  - **receive** carries a unit cost and moves the weighted average;
 *  - **adjust** carries none and must not, or a stocktake would silently
 *    revalue the shelf;
 *  - **transfer** moves stock at the source's current average, inventing and
 *    destroying nothing.
 *
 * The CSV importer on this page does the same job in bulk. This is for the one
 * box you found behind a shelf.
 */

type Mode = 'receive' | 'adjust' | 'transfer';

const MODE_LABELS: Record<Mode, string> = {
  receive: 'Receive stock',
  adjust: 'Adjust stock',
  transfer: 'Transfer between warehouses',
};

const MODE_HELP: Record<Mode, string> = {
  receive:
    'Goods arriving without a purchase order. The unit cost you enter moves the weighted average.',
  adjust:
    'A correction. Negative writes stock off, positive writes it on. The average cost is left alone.',
  transfer:
    'Moves stock from one warehouse to another at the source’s current average cost. Both legs land together.',
};

interface Line {
  key: string;
  variantId: number;
  sku: string;
  productName: string;
  available: number | null;
  qty: string;
  unitCost: string;
}

let seq = 0;
const nextKey = () => `sm-${(seq += 1)}`;

export function StockMovementForm({
  open,
  mode,
  onClose,
}: {
  open: boolean;
  mode: Mode;
  onClose: () => void;
}) {
  const { data: warehouses } = useWarehouses();
  const receive = useCreateReceipt();
  const adjust = useCreateAdjustment();
  const transfer = useCreateTransfer();

  const [warehouseId, setWarehouseId] = useState<number | ''>('');
  const [toWarehouseId, setToWarehouseId] = useState<number | ''>('');
  const [reason, setReason] = useState('');
  const [lines, setLines] = useState<Line[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setError(null);
    setReason('');
    setLines([]);
    setWarehouseId(warehouses?.find((w) => w.isDefault)?.id ?? warehouses?.[0]?.id ?? '');
    setToWarehouseId('');
  }, [open, mode, warehouses]);

  function addLine(variant: VariantSearchRow) {
    setLines((current) => {
      if (current.some((l) => l.variantId === variant.id)) {
        toast.info(`${variant.sku} is already on this list`);
        return current;
      }
      return [
        ...current,
        {
          key: nextKey(),
          variantId: variant.id,
          sku: variant.sku,
          productName: variant.productName,
          available: variant.available,
          qty: mode === 'adjust' ? '-1' : '1',
          unitCost: '',
        },
      ];
    });
  }

  function patch(key: string, changes: Partial<Line>) {
    setLines((current) => current.map((l) => (l.key === key ? { ...l, ...changes } : l)));
  }

  async function submit() {
    setError(null);
    try {
      if (mode === 'receive') {
        await receive.mutateAsync({
          warehouseId: Number(warehouseId),
          reason: reason.trim() || undefined,
          lines: lines.map((l) => ({
            variantId: l.variantId,
            qty: Number(l.qty),
            unitCost: Number(l.unitCost).toFixed(4),
          })),
        });
        toast.success(`Received ${lines.length} line(s)`);
      } else if (mode === 'adjust') {
        await adjust.mutateAsync({
          warehouseId: Number(warehouseId),
          reason: reason.trim(),
          lines: lines.map((l) => ({ variantId: l.variantId, qtyDelta: Number(l.qty) })),
        });
        toast.success(`Adjusted ${lines.length} line(s)`);
      } else {
        await transfer.mutateAsync({
          fromWarehouseId: Number(warehouseId),
          toWarehouseId: Number(toWarehouseId),
          reason: reason.trim(),
          lines: lines.map((l) => ({ variantId: l.variantId, qty: Number(l.qty) })),
        });
        toast.success(`Transferred ${lines.length} line(s)`);
      }
      onClose();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not apply that movement');
    }
  }

  const needsCost = mode === 'receive';
  const needsReason = mode !== 'receive';

  const linesValid = lines.every((l) => {
    const qty = Number(l.qty);
    if (!Number.isInteger(qty)) return false;
    if (mode === 'adjust') return qty !== 0;
    if (!needsCost) return qty > 0;
    return qty > 0 && l.unitCost.trim() !== '' && Number(l.unitCost) >= 0;
  });

  const valid =
    warehouseId !== '' &&
    lines.length > 0 &&
    linesValid &&
    (!needsReason || reason.trim().length >= 3) &&
    (mode !== 'transfer' || (toWarehouseId !== '' && toWarehouseId !== warehouseId));

  const busy = receive.isPending || adjust.isPending || transfer.isPending;

  return (
    <Drawer open={open} onClose={onClose} size="wide" title={MODE_LABELS[mode]} subtitle={MODE_HELP[mode]}>
      <div className="space-y-4">
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="space-y-1 text-sm">
            <span className="text-muted-foreground">
              {mode === 'transfer' ? 'From warehouse' : 'Warehouse'}
            </span>
            <Select
              value={warehouseId}
              onChange={(event) =>
                setWarehouseId(event.target.value ? Number(event.target.value) : '')
              }
              className="w-full"
            >
              {warehouses?.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.code} — {w.name}
                </option>
              ))}
            </Select>
          </label>

          {mode === 'transfer' && (
            <label className="space-y-1 text-sm">
              <span className="text-muted-foreground">To warehouse</span>
              <Select
                value={toWarehouseId}
                onChange={(event) =>
                  setToWarehouseId(event.target.value ? Number(event.target.value) : '')
                }
                className="w-full"
              >
                <option value="">Choose…</option>
                {warehouses
                  ?.filter((w) => w.id !== warehouseId)
                  .map((w) => (
                    <option key={w.id} value={w.id}>
                      {w.code} — {w.name}
                    </option>
                  ))}
              </Select>
            </label>
          )}
        </div>

        <label className="block space-y-1 text-sm">
          <span className="text-muted-foreground">
            Reason {needsReason ? '(required — it goes on every ledger row)' : '(optional)'}
          </span>
          <Input
            value={reason}
            onChange={(event) => setReason(event.target.value)}
            placeholder={
              mode === 'adjust'
                ? 'e.g. stocktake correction, aisle 3'
                : mode === 'transfer'
                  ? 'e.g. rebalancing for the sale'
                  : 'e.g. sample box from the supplier'
            }
          />
        </label>

        <div className="space-y-2">
          <VariantPicker
            warehouseId={warehouseId === '' ? undefined : Number(warehouseId)}
            onSelect={addLine}
            placeholder="Add a SKU — search SKU, barcode or product…"
          />

          {lines.length === 0 ? (
            <p className="rounded-md border border-dashed border-border px-3 py-6 text-center text-sm text-muted-foreground">
              No items yet.
            </p>
          ) : (
            <div className="overflow-x-auto rounded-md border border-border">
              <table className="w-full border-collapse text-left text-sm">
                <thead className="border-b border-border bg-muted/40 text-xs text-muted-foreground">
                  <tr>
                    <th className="px-3 py-2 font-medium">Item</th>
                    <th className="px-3 py-2 text-right font-medium">
                      {mode === 'adjust' ? 'Change by' : 'Quantity'}
                    </th>
                    {needsCost && <th className="px-3 py-2 text-right font-medium">Unit cost</th>}
                    <th className="px-3 py-2" />
                  </tr>
                </thead>
                <tbody>
                  {lines.map((line) => (
                    <tr key={line.key} className="border-b border-border last:border-0">
                      <td className="px-3 py-2">
                        <span className="block font-mono text-xs">{line.sku}</span>
                        <span className="block truncate text-xs text-muted-foreground">
                          {line.productName}
                        </span>
                        {line.available !== null && (
                          <span className="text-xs text-muted-foreground">
                            {line.available} available here
                          </span>
                        )}
                      </td>
                      <td className="px-3 py-2 text-right">
                        <Input
                          type="number"
                          step={1}
                          value={line.qty}
                          onChange={(event) => patch(line.key, { qty: event.target.value })}
                          className="w-24 text-right tabular-nums"
                        />
                      </td>
                      {needsCost && (
                        <td className="px-3 py-2 text-right">
                          <Input
                            type="number"
                            step="0.01"
                            min={0}
                            value={line.unitCost}
                            onChange={(event) => patch(line.key, { unitCost: event.target.value })}
                            placeholder="0.00"
                            className="w-28 text-right tabular-nums"
                          />
                        </td>
                      )}
                      <td className="px-3 py-2 text-right">
                        <Button
                          variant="ghost"
                          aria-label={`Remove ${line.sku}`}
                          onClick={() =>
                            setLines((current) => current.filter((l) => l.key !== line.key))
                          }
                        >
                          <Trash2 className="size-4" aria-hidden />
                        </Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {mode === 'receive' && (
          <p className="rounded-md border border-border bg-muted/30 px-3 py-2 text-xs text-muted-foreground">
            Receiving is the only thing that moves average cost. If these goods came against a
            purchase order, receive them there instead so the PO closes out.
          </p>
        )}

        {error && (
          <p className="rounded-md border border-destructive/40 bg-destructive/5 px-3 py-2 text-sm text-destructive">
            {error}
          </p>
        )}

        <div className="flex justify-end gap-2 border-t border-border pt-4">
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" disabled={!valid || busy} onClick={() => void submit()}>
            {MODE_LABELS[mode]}
          </Button>
        </div>
      </div>
    </Drawer>
  );
}

import { useEffect, useState } from 'react';
import { Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import type { VariantSearchRow } from '@inventory/shared';
import { ApiError } from '@/lib/api-client';
import { Button, Drawer, Input, Select } from '@/components/ui/primitives';
import { VariantPicker } from '@/features/catalog/variant-picker';
import { useWarehouses } from '@/features/catalog/api';
import { useSuppliers } from '@/features/costing/api';
import { useCreatePurchaseOrder } from './api';

/**
 * Raise a purchase order.
 *
 * A PO is created as a draft and changes nothing. Issuing it is the separate
 * step that puts the quantity into **in transit** — visible, but not sellable,
 * because it is not there yet. Receiving is what finally moves it to on-hand
 * and recalculates the average cost.
 *
 * Line prices default to the supplier's agreed price where one is on file, and
 * are editable because quoted prices move.
 */

interface Line {
  key: string;
  variantId: number;
  sku: string;
  productName: string;
  qtyOrdered: string;
  unitPrice: string;
}

let seq = 0;
const nextKey = () => `po-${(seq += 1)}`;

export function PoForm({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { data: suppliers } = useSuppliers();
  const { data: warehouses } = useWarehouses();
  const create = useCreatePurchaseOrder();

  const [supplierId, setSupplierId] = useState<number | ''>('');
  const [warehouseId, setWarehouseId] = useState<number | ''>('');
  const [expectedDate, setExpectedDate] = useState('');
  const [reference, setReference] = useState('');
  const [notes, setNotes] = useState('');
  const [lines, setLines] = useState<Line[]>([]);
  const [error, setError] = useState<string | null>(null);

  const supplier = suppliers?.find((s) => s.id === supplierId);

  useEffect(() => {
    if (!open) return;
    setError(null);
    setSupplierId('');
    setExpectedDate('');
    setReference('');
    setNotes('');
    setLines([]);
    setWarehouseId(warehouses?.find((w) => w.isDefault)?.id ?? warehouses?.[0]?.id ?? '');
  }, [open, warehouses]);

  // Suggest an arrival date from the supplier's lead time, as a starting point.
  useEffect(() => {
    if (!supplier?.leadTimeDays) return;
    const due = new Date();
    due.setDate(due.getDate() + supplier.leadTimeDays);
    setExpectedDate(due.toISOString().slice(0, 10));
  }, [supplier]);

  function addLine(variant: VariantSearchRow) {
    setLines((current) => {
      if (current.some((l) => l.variantId === variant.id)) {
        toast.info(`${variant.sku} is already on this order`);
        return current;
      }
      return [
        ...current,
        {
          key: nextKey(),
          variantId: variant.id,
          sku: variant.sku,
          productName: variant.productName,
          qtyOrdered: '1',
          unitPrice: '',
        },
      ];
    });
  }

  function patch(key: string, changes: Partial<Line>) {
    setLines((current) => current.map((l) => (l.key === key ? { ...l, ...changes } : l)));
  }

  const total = lines.reduce(
    (sum, l) => sum + (Number(l.qtyOrdered) || 0) * (Number(l.unitPrice) || 0),
    0,
  );

  async function submit() {
    setError(null);
    try {
      const order = await create.mutateAsync({
        supplierId: Number(supplierId),
        warehouseId: Number(warehouseId),
        currency: supplier?.currency ?? 'GBP',
        expectedDate: expectedDate || null,
        reference: reference.trim() || null,
        notes: notes.trim() || null,
        lines: lines.map((l) => ({
          variantId: l.variantId,
          qtyOrdered: Number(l.qtyOrdered),
          // Blank means "use the supplier's agreed price", which the server knows.
          unitPrice: l.unitPrice.trim() === '' ? undefined : Number(l.unitPrice).toFixed(4),
        })),
      });
      toast.success(`${order.poNumber} saved as a draft — issue it when you send it`);
      onClose();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not save that purchase order');
    }
  }

  const valid =
    supplierId !== '' &&
    warehouseId !== '' &&
    lines.length > 0 &&
    lines.every((l) => (Number(l.qtyOrdered) || 0) > 0);

  return (
    <Drawer
      open={open}
      onClose={onClose}
      size="wide"
      title="New purchase order"
      subtitle="Saved as a draft. Issuing it is what puts the quantity into in-transit."
    >
      <div className="space-y-4">
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="space-y-1 text-sm">
            <span className="text-muted-foreground">Supplier</span>
            <Select
              value={supplierId}
              onChange={(event) =>
                setSupplierId(event.target.value ? Number(event.target.value) : '')
              }
              className="w-full"
            >
              <option value="">Choose…</option>
              {suppliers
                ?.filter((s) => !s.isArchived)
                .map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name} ({s.code})
                  </option>
                ))}
            </Select>
          </label>

          <label className="space-y-1 text-sm">
            <span className="text-muted-foreground">Deliver to</span>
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

          <label className="space-y-1 text-sm">
            <span className="text-muted-foreground">Expected date</span>
            <Input
              type="date"
              value={expectedDate}
              onChange={(event) => setExpectedDate(event.target.value)}
            />
            {supplier?.leadTimeDays ? (
              <span className="block text-xs text-muted-foreground">
                Suggested from a {supplier.leadTimeDays}-day lead time.
              </span>
            ) : (
              supplier && (
                <span className="block text-xs text-muted-foreground">
                  This supplier has no lead time on file.
                </span>
              )
            )}
          </label>

          <label className="space-y-1 text-sm">
            <span className="text-muted-foreground">Their reference</span>
            <Input value={reference} onChange={(event) => setReference(event.target.value)} />
          </label>
        </div>

        <div className="space-y-2">
          <VariantPicker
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
                    <th className="px-3 py-2 text-right font-medium">Quantity</th>
                    <th className="px-3 py-2 text-right font-medium">Unit price</th>
                    <th className="px-3 py-2 text-right font-medium">Total</th>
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
                      </td>
                      <td className="px-3 py-2 text-right">
                        <Input
                          type="number"
                          min={1}
                          value={line.qtyOrdered}
                          onChange={(event) => patch(line.key, { qtyOrdered: event.target.value })}
                          className="w-24 text-right tabular-nums"
                        />
                      </td>
                      <td className="px-3 py-2 text-right">
                        <Input
                          type="number"
                          step="0.01"
                          min={0}
                          value={line.unitPrice}
                          onChange={(event) => patch(line.key, { unitPrice: event.target.value })}
                          placeholder="agreed"
                          className="w-28 text-right tabular-nums"
                        />
                      </td>
                      <td className="px-3 py-2 text-right tabular-nums">
                        {(
                          (Number(line.qtyOrdered) || 0) * (Number(line.unitPrice) || 0)
                        ).toFixed(2)}
                      </td>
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

          <p className="text-xs text-muted-foreground">
            Leave a price blank to use the supplier&rsquo;s agreed price for that variant.
          </p>
        </div>

        <div className="flex items-baseline justify-between border-t border-border pt-3">
          <span className="text-sm text-muted-foreground">Order total</span>
          <span className="text-lg font-semibold tabular-nums">
            {total.toFixed(2)} {supplier?.currency ?? ''}
          </span>
        </div>

        <label className="block space-y-1 text-sm">
          <span className="text-muted-foreground">Notes</span>
          <Input value={notes} onChange={(event) => setNotes(event.target.value)} />
        </label>

        {error && (
          <p className="rounded-md border border-destructive/40 bg-destructive/5 px-3 py-2 text-sm text-destructive">
            {error}
          </p>
        )}

        <div className="flex justify-end gap-2 border-t border-border pt-4">
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" disabled={!valid || create.isPending} onClick={() => void submit()}>
            Save draft PO
          </Button>
        </div>
      </div>
    </Drawer>
  );
}

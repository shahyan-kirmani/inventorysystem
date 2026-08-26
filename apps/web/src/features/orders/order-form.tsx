import { useEffect, useMemo, useState } from 'react';
import { Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import type { OrderLineInput, VariantSearchRow } from '@inventory/shared';
import { ApiError } from '@/lib/api-client';
import { Badge, Button, Drawer, Input, Select } from '@/components/ui/primitives';
import { VariantPicker } from '@/features/catalog/variant-picker';
import { useWarehouses } from '@/features/catalog/api';
import { usePlatforms } from '@/features/listings/api';
import { useCreateOrder, useOrder, useUpdateOrder } from './api';

/**
 * Manual order entry.
 *
 * Nothing arrives from a marketplace: every order is keyed in from whatever the
 * platform's own screen says. So the form's job is to make that transcription
 * fast and hard to get wrong —
 *
 *  - the SKU picker shows **available** stock in the chosen warehouse, because
 *    available is what decides whether the order can be confirmed;
 *  - a line's price pre-fills from that platform's listing and stays editable,
 *    since marketplaces discount and the order must record what was charged;
 *  - confirming is a deliberate second step, offered here as a checkbox, so a
 *    half-typed order never reserves stock.
 *
 * Editing is deliberately restricted to drafts: once confirmed, stock is
 * reserved against the lines and changing them belongs to cancel and return,
 * not to an edit form.
 */

interface Line {
  /** Local key: order lines have no id until the order is saved. */
  key: string;
  variantId: number;
  sku: string;
  productName: string;
  variantName: string | null;
  available: number | null;
  listingId: number | null;
  qtyOrdered: string;
  unitPrice: string;
  lineDiscount: string;
}

let lineSeq = 0;
const nextKey = () => `line-${(lineSeq += 1)}`;

/** Money in, money out: never a float, always the string the API expects. */
function money(value: string, fallback = '0.0000'): string {
  const trimmed = value.trim();
  if (trimmed === '') return fallback;
  const n = Number(trimmed);
  return Number.isFinite(n) ? n.toFixed(4) : fallback;
}

function lineTotal(line: Line): number {
  const qty = Number(line.qtyOrdered) || 0;
  const price = Number(line.unitPrice) || 0;
  const discount = Number(line.lineDiscount) || 0;
  return qty * price - discount;
}

export function OrderForm({
  open,
  orderId,
  onClose,
}: {
  open: boolean;
  /** Null to create; an id to edit that draft. */
  orderId: number | null;
  onClose: () => void;
}) {
  const isEdit = orderId !== null;
  const { data: existing } = useOrder(isEdit ? orderId : null);
  const { data: platforms } = usePlatforms();
  const { data: warehouses } = useWarehouses();

  const create = useCreateOrder();
  const update = useUpdateOrder();

  const [platformId, setPlatformId] = useState<number | ''>('');
  const [warehouseId, setWarehouseId] = useState<number | ''>('');
  const [externalOrderId, setExternalOrderId] = useState('');
  const [customerName, setCustomerName] = useState('');
  const [customerEmail, setCustomerEmail] = useState('');
  const [shippingAddress, setShippingAddress] = useState('');
  const [shippingCountry, setShippingCountry] = useState('');
  const [placedAt, setPlacedAt] = useState('');
  const [discounts, setDiscounts] = useState('');
  const [shippingCharged, setShippingCharged] = useState('');
  const [taxCharged, setTaxCharged] = useState('');
  const [notes, setNotes] = useState('');
  const [lines, setLines] = useState<Line[]>([]);
  const [confirmNow, setConfirmNow] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const platform = platforms?.find((p) => p.id === platformId);

  // Reset cleanly between openings, and load the draft being edited.
  useEffect(() => {
    if (!open) return;
    setError(null);
    setConfirmNow(false);

    if (isEdit && existing) {
      setPlatformId(existing.platformId);
      setWarehouseId(existing.warehouseId);
      setExternalOrderId(existing.externalOrderId ?? '');
      setCustomerName(existing.customerName ?? '');
      setCustomerEmail(existing.customerEmail ?? '');
      setShippingAddress(existing.shippingAddress ?? '');
      setShippingCountry(existing.shippingCountry ?? '');
      setPlacedAt(existing.placedAt ? existing.placedAt.slice(0, 10) : '');
      setDiscounts(existing.discounts);
      setShippingCharged(existing.shippingCharged);
      setTaxCharged(existing.taxCharged);
      setNotes(existing.notes ?? '');
      setLines(
        existing.lines.map((l) => ({
          key: nextKey(),
          variantId: l.variantId,
          sku: l.sku,
          productName: l.productName,
          // The order line carries the SKU and product, not the variant label.
          variantName: null,
          available: null,
          listingId: l.listingId,
          qtyOrdered: String(l.qtyOrdered),
          unitPrice: l.unitPrice,
          lineDiscount: l.lineDiscount,
        })),
      );
      return;
    }

    if (!isEdit) {
      setPlatformId('');
      setExternalOrderId('');
      setCustomerName('');
      setCustomerEmail('');
      setShippingAddress('');
      setShippingCountry('');
      setPlacedAt('');
      setDiscounts('');
      setShippingCharged('');
      setTaxCharged('');
      setNotes('');
      setLines([]);
      // Default to the warehouse marked default, since most shops have one.
      setWarehouseId(warehouses?.find((w) => w.isDefault)?.id ?? warehouses?.[0]?.id ?? '');
    }
  }, [open, isEdit, existing, warehouses]);

  function addLine(variant: VariantSearchRow) {
    setLines((current) => {
      // Two lines for one SKU would confuse dispatch; bump the quantity instead.
      const found = current.find((l) => l.variantId === variant.id);
      if (found) {
        toast.info(`${variant.sku} is already on this order — quantity increased`);
        return current.map((l) =>
          l.variantId === variant.id
            ? { ...l, qtyOrdered: String((Number(l.qtyOrdered) || 0) + 1) }
            : l,
        );
      }

      return [
        ...current,
        {
          key: nextKey(),
          variantId: variant.id,
          sku: variant.sku,
          productName: variant.productName,
          variantName: variant.name,
          available: variant.available,
          listingId: variant.listingId,
          qtyOrdered: '1',
          // Pre-filled from the platform's listing, and editable — a
          // marketplace promotion means the order charged something else.
          unitPrice: variant.listingPrice ?? '',
          lineDiscount: '',
        },
      ];
    });
  }

  function patchLine(key: string, changes: Partial<Line>) {
    setLines((current) => current.map((l) => (l.key === key ? { ...l, ...changes } : l)));
  }

  const goodsTotal = useMemo(() => lines.reduce((sum, l) => sum + lineTotal(l), 0), [lines]);
  const orderTotal =
    goodsTotal - (Number(discounts) || 0) + (Number(shippingCharged) || 0) + (Number(taxCharged) || 0);

  /** Lines the picker flagged as short. Only a warning: confirming is the gate. */
  const short = lines.filter(
    (l) => l.available !== null && (Number(l.qtyOrdered) || 0) > l.available,
  );

  const missingPrice = lines.some((l) => l.unitPrice.trim() === '');
  const valid =
    platformId !== '' &&
    warehouseId !== '' &&
    lines.length > 0 &&
    lines.every((l) => (Number(l.qtyOrdered) || 0) > 0) &&
    !missingPrice;

  async function submit() {
    setError(null);

    const payloadLines: OrderLineInput[] = lines.map((l) => ({
      variantId: l.variantId,
      qtyOrdered: Number(l.qtyOrdered),
      unitPrice: money(l.unitPrice),
      lineDiscount: money(l.lineDiscount),
      listingId: l.listingId ?? undefined,
    }));

    const common = {
      warehouseId: Number(warehouseId),
      externalOrderId: externalOrderId.trim() || null,
      customerName: customerName.trim() || null,
      customerEmail: customerEmail.trim() || null,
      shippingAddress: shippingAddress.trim() || null,
      shippingCountry: shippingCountry.trim().toUpperCase() || null,
      discounts: money(discounts),
      shippingCharged: money(shippingCharged),
      taxCharged: money(taxCharged),
      notes: notes.trim() || null,
      lines: payloadLines,
    };

    try {
      if (isEdit && orderId !== null) {
        await update.mutateAsync({ id: orderId, body: common });
        toast.success('Draft updated');
      } else {
        const order = await create.mutateAsync({
          ...common,
          platformId: Number(platformId),
          currency: platform?.currency,
          // The API wants a full timestamp; a date alone is what people type.
          placedAt: placedAt ? new Date(`${placedAt}T00:00:00Z`).toISOString() : null,
          confirm: confirmNow,
        });
        toast.success(
          confirmNow
            ? `${order.orderNumber} created and confirmed — stock reserved`
            : `${order.orderNumber} saved as a draft`,
        );
      }
      onClose();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not save this order');
    }
  }

  const busy = create.isPending || update.isPending;

  return (
    <Drawer
      open={open}
      onClose={onClose}
      size="wide"
      title={isEdit ? 'Edit draft order' : 'New order'}
      subtitle={
        isEdit
          ? 'Only drafts can be edited. Saving replaces the whole line set.'
          : 'Key in what the marketplace screen says. Confirming reserves stock.'
      }
    >
      <div className="space-y-5">
        {/* ------------------------------------------------------ where */}
        <section className="grid gap-3 sm:grid-cols-2">
          <label className="space-y-1 text-sm">
            <span className="text-muted-foreground">Platform</span>
            <Select
              value={platformId}
              disabled={isEdit}
              onChange={(event) =>
                setPlatformId(event.target.value ? Number(event.target.value) : '')
              }
              className="w-full"
            >
              <option value="">Choose a platform…</option>
              {platforms?.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} ({p.currency})
                </option>
              ))}
            </Select>
          </label>

          <label className="space-y-1 text-sm">
            <span className="text-muted-foreground">Ships from</span>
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
            <span className="text-muted-foreground">Their order number</span>
            <Input
              value={externalOrderId}
              onChange={(event) => setExternalOrderId(event.target.value)}
              placeholder="e.g. 577482910384"
            />
          </label>

          <label className="space-y-1 text-sm">
            <span className="text-muted-foreground">Date placed</span>
            <Input
              type="date"
              value={placedAt}
              onChange={(event) => setPlacedAt(event.target.value)}
            />
          </label>
        </section>

        {/* ------------------------------------------------------ lines */}
        <section className="space-y-2">
          <div className="flex items-baseline justify-between">
            <h3 className="text-sm font-medium">Items</h3>
            {platformId === '' && (
              <span className="text-xs text-muted-foreground">
                Choose a platform to pre-fill prices
              </span>
            )}
          </div>

          <VariantPicker
            warehouseId={warehouseId === '' ? undefined : Number(warehouseId)}
            platformId={platformId === '' ? undefined : Number(platformId)}
            onSelect={addLine}
            placeholder="Add an item — search SKU, barcode or product…"
          />

          {lines.length === 0 ? (
            <p className="rounded-md border border-dashed border-border px-3 py-6 text-center text-sm text-muted-foreground">
              No items yet. Search above to add the first one.
            </p>
          ) : (
            <div className="overflow-x-auto rounded-md border border-border">
              <table className="w-full min-w-xl border-collapse text-left text-sm">
                <thead className="border-b border-border bg-muted/40 text-xs text-muted-foreground">
                  <tr>
                    <th className="px-3 py-2 font-medium">Item</th>
                    <th className="px-3 py-2 text-right font-medium">Qty</th>
                    <th className="px-3 py-2 text-right font-medium">Unit price</th>
                    <th className="px-3 py-2 text-right font-medium">Discount</th>
                    <th className="px-3 py-2 text-right font-medium">Total</th>
                    <th className="px-3 py-2" />
                  </tr>
                </thead>
                <tbody>
                  {lines.map((line) => {
                    const isShort =
                      line.available !== null && (Number(line.qtyOrdered) || 0) > line.available;

                    return (
                      <tr key={line.key} className="border-b border-border last:border-0">
                        <td className="px-3 py-2">
                          <span className="block font-mono text-xs">{line.sku}</span>
                          <span className="block truncate text-xs text-muted-foreground">
                            {line.productName}
                            {line.variantName ? ` · ${line.variantName}` : ''}
                          </span>
                          {line.available !== null && (
                            <span
                              className={`text-xs ${isShort ? 'text-destructive' : 'text-muted-foreground'}`}
                            >
                              {line.available} available
                            </span>
                          )}
                        </td>
                        <td className="px-3 py-2 text-right">
                          <Input
                            type="number"
                            min={1}
                            value={line.qtyOrdered}
                            onChange={(event) =>
                              patchLine(line.key, { qtyOrdered: event.target.value })
                            }
                            className="w-20 text-right tabular-nums"
                          />
                        </td>
                        <td className="px-3 py-2 text-right">
                          <Input
                            type="number"
                            step="0.01"
                            min={0}
                            value={line.unitPrice}
                            onChange={(event) =>
                              patchLine(line.key, { unitPrice: event.target.value })
                            }
                            placeholder="0.00"
                            className="w-28 text-right tabular-nums"
                          />
                        </td>
                        <td className="px-3 py-2 text-right">
                          <Input
                            type="number"
                            step="0.01"
                            min={0}
                            value={line.lineDiscount}
                            onChange={(event) =>
                              patchLine(line.key, { lineDiscount: event.target.value })
                            }
                            placeholder="0.00"
                            className="w-24 text-right tabular-nums"
                          />
                        </td>
                        <td className="px-3 py-2 text-right tabular-nums">
                          {lineTotal(line).toFixed(2)}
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
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>

        {/* ------------------------------------------------- order money */}
        <section className="grid gap-3 sm:grid-cols-3">
          <label className="space-y-1 text-sm">
            <span className="text-muted-foreground">Order discount</span>
            <Input
              type="number"
              step="0.01"
              value={discounts}
              onChange={(event) => setDiscounts(event.target.value)}
              placeholder="0.00"
              className="text-right tabular-nums"
            />
          </label>
          <label className="space-y-1 text-sm">
            <span className="text-muted-foreground">Shipping charged</span>
            <Input
              type="number"
              step="0.01"
              value={shippingCharged}
              onChange={(event) => setShippingCharged(event.target.value)}
              placeholder="0.00"
              className="text-right tabular-nums"
            />
          </label>
          <label className="space-y-1 text-sm">
            <span className="text-muted-foreground">Tax charged</span>
            <Input
              type="number"
              step="0.01"
              value={taxCharged}
              onChange={(event) => setTaxCharged(event.target.value)}
              placeholder="0.00"
              className="text-right tabular-nums"
            />
          </label>
        </section>

        <div className="flex items-baseline justify-between border-t border-border pt-3">
          <span className="text-sm text-muted-foreground">Order total</span>
          <span className="text-lg font-semibold tabular-nums">
            {orderTotal.toFixed(2)} {platform?.currency ?? ''}
          </span>
        </div>

        {/* ----------------------------------------------------- customer */}
        <section className="grid gap-3 sm:grid-cols-2">
          <label className="space-y-1 text-sm">
            <span className="text-muted-foreground">Customer name</span>
            <Input
              value={customerName}
              onChange={(event) => setCustomerName(event.target.value)}
            />
          </label>
          <label className="space-y-1 text-sm">
            <span className="text-muted-foreground">Customer email</span>
            <Input
              type="email"
              value={customerEmail}
              onChange={(event) => setCustomerEmail(event.target.value)}
            />
          </label>
          <label className="space-y-1 text-sm sm:col-span-2">
            <span className="text-muted-foreground">Shipping address</span>
            <Input
              value={shippingAddress}
              onChange={(event) => setShippingAddress(event.target.value)}
            />
          </label>
          <label className="space-y-1 text-sm">
            <span className="text-muted-foreground">Country (2 letters)</span>
            <Input
              value={shippingCountry}
              maxLength={2}
              onChange={(event) => setShippingCountry(event.target.value.toUpperCase())}
              placeholder="GB"
              className="w-24"
            />
          </label>
          <label className="space-y-1 text-sm">
            <span className="text-muted-foreground">Notes</span>
            <Input value={notes} onChange={(event) => setNotes(event.target.value)} />
          </label>
        </section>

        {/* ------------------------------------------------------ confirm */}
        {!isEdit && (
          <label className="flex items-start gap-2 rounded-md border border-border p-3 text-sm">
            <input
              type="checkbox"
              className="mt-1"
              checked={confirmNow}
              onChange={(event) => setConfirmNow(event.target.checked)}
            />
            <span>
              Confirm straight away
              <span className="block text-xs text-muted-foreground">
                Reserves the stock in the same transaction. Leave it off to keep the order as a
                draft you can still edit.
              </span>
            </span>
          </label>
        )}

        {short.length > 0 && (
          <p className="rounded-md border border-destructive/40 bg-destructive/5 px-3 py-2 text-sm text-destructive">
            {short.map((l) => l.sku).join(', ')} {short.length === 1 ? 'has' : 'have'} less
            available than ordered. You can still save the draft — confirming is what will be
            refused.
          </p>
        )}

        {missingPrice && lines.length > 0 && (
          <p className="text-sm text-muted-foreground">
            Every line needs a price. This platform has no listing for one of them, so type what
            was charged.
          </p>
        )}

        {error && (
          <p className="rounded-md border border-destructive/40 bg-destructive/5 px-3 py-2 text-sm text-destructive">
            {error}
          </p>
        )}

        <div className="flex items-center justify-end gap-2 border-t border-border pt-4">
          {isEdit && existing && <Badge tone="muted">{existing.status}</Badge>}
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" disabled={!valid || busy} onClick={() => void submit()}>
            {isEdit ? 'Save draft' : confirmNow ? 'Create and confirm' : 'Save draft'}
          </Button>
        </div>
      </div>
    </Drawer>
  );
}

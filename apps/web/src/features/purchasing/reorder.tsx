import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import type {
  DraftPoFromReorderBody,
  Paginated,
  PurchaseOrder,
  ReorderRecommendation,
  UpsertReorderSettingsBody,
} from '@inventory/shared';
import { ApiError, api } from '@/lib/api-client';
import { Button, Drawer, EmptyState, Input, Select } from '@/components/ui/primitives';
import { useWarehouses } from '@/features/catalog/api';
import { purchasingKeys } from './api';

/**
 * Reorder recommendations, and the settings behind them.
 *
 * Every input is shown next to the number it produced, deliberately: a
 * recommendation you cannot argue with is one you either follow blindly or
 * ignore entirely. If the suggestion looks wrong, one of the inputs is wrong,
 * and this table shows which.
 *
 *   average daily sales   = units sold in window / window days
 *   demand over lead time = average daily sales * lead time days
 *   safety stock          = average daily sales * safety stock days
 *   reorder point         = demand over lead time + safety stock
 */

const reorderKeys = {
  recommendations: (warehouseId?: number, onlyBelow?: boolean) =>
    ['purchasing', 'reorder', warehouseId, onlyBelow] as const,
};

function useRecommendations(warehouseId: number | undefined, onlyBelowPoint: boolean) {
  return useQuery({
    queryKey: reorderKeys.recommendations(warehouseId, onlyBelowPoint),
    queryFn: () =>
      api.get<Paginated<ReorderRecommendation>>('/api/reorder/recommendations', {
        query: { warehouseId, onlyBelowPoint: String(onlyBelowPoint), pageSize: 100 },
      }),
  });
}

function useReorderMutation<TVariables, TResult>(fn: (v: TVariables) => Promise<TResult>) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: purchasingKeys.all }),
  });
}

export function ReorderTab() {
  const { data: warehouses } = useWarehouses();
  const [warehouseId, setWarehouseId] = useState<number | undefined>();
  const [onlyBelowPoint, setOnlyBelowPoint] = useState(true);
  const [editing, setEditing] = useState<ReorderRecommendation | null>(null);
  const [selected, setSelected] = useState<Set<number>>(new Set());

  const { data, isLoading } = useRecommendations(warehouseId, onlyBelowPoint);
  const draftPo = useReorderMutation((body: DraftPoFromReorderBody) =>
    api.post<PurchaseOrder>('/api/reorder/draft-po', body),
  );

  const rows = data?.data ?? [];

  function toggle(variantId: number) {
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(variantId)) next.delete(variantId);
      else next.add(variantId);
      return next;
    });
  }

  /** A draft PO covers one supplier and one warehouse, so the selection must too. */
  const chosen = rows.filter((r) => selected.has(r.variantId));
  const supplierIds = new Set(chosen.map((r) => r.preferredSupplierId));
  const warehouseIds = new Set(chosen.map((r) => r.warehouseId));
  const missingSupplier = chosen.some((r) => r.preferredSupplierId === null);

  const canDraft =
    chosen.length > 0 && !missingSupplier && supplierIds.size === 1 && warehouseIds.size === 1;

  async function raiseDraft() {
    const first = chosen[0];
    if (!first?.preferredSupplierId) return;

    try {
      const po = await draftPo.mutateAsync({
        warehouseId: first.warehouseId,
        supplierId: first.preferredSupplierId,
        variantIds: chosen.map((r) => r.variantId),
        reviewPeriodDays: 30,
      });
      toast.success(`${po.poNumber} drafted from ${chosen.length} recommendation(s)`);
      setSelected(new Set());
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : 'Could not draft that PO');
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <Select
          value={warehouseId ?? ''}
          onChange={(event) =>
            setWarehouseId(event.target.value ? Number(event.target.value) : undefined)
          }
        >
          <option value="">All warehouses</option>
          {warehouses?.map((w) => (
            <option key={w.id} value={w.id}>
              {w.code} — {w.name}
            </option>
          ))}
        </Select>

        <label className="flex items-center gap-2 text-sm text-muted-foreground">
          <input
            type="checkbox"
            checked={onlyBelowPoint}
            onChange={(event) => setOnlyBelowPoint(event.target.checked)}
          />
          Only those below their reorder point
        </label>

        <div className="ml-auto flex items-center gap-2">
          {chosen.length > 0 && (
            <span className="text-sm text-muted-foreground">{chosen.length} selected</span>
          )}
          <Button
            variant="primary"
            disabled={!canDraft || draftPo.isPending}
            onClick={() => void raiseDraft()}
          >
            Draft a PO
          </Button>
        </div>
      </div>

      {chosen.length > 0 && !canDraft && (
        <p className="rounded-md border border-border bg-muted/30 px-3 py-2 text-sm text-muted-foreground">
          {missingSupplier
            ? 'One of the selected lines has no preferred supplier. Set one on the variant first.'
            : 'A draft PO covers one supplier and one warehouse — narrow the selection.'}
        </p>
      )}

      <div className="overflow-x-auto rounded-[var(--radius)] border border-border">
        <table className="w-full min-w-3xl border-collapse text-left text-sm">
          <thead className="border-b border-border bg-muted/40 text-xs text-muted-foreground">
            <tr>
              <th className="w-10 px-3 py-2.5" />
              <th className="px-4 py-2.5 font-medium">SKU</th>
              <th className="px-4 py-2.5 font-medium">Warehouse</th>
              <th className="px-4 py-2.5 text-right font-medium">Sold / day</th>
              <th className="px-4 py-2.5 text-right font-medium">Lead time</th>
              <th className="px-4 py-2.5 text-right font-medium">Safety</th>
              <th className="px-4 py-2.5 text-right font-medium">Reorder at</th>
              <th className="px-4 py-2.5 text-right font-medium">Projected</th>
              <th className="px-4 py-2.5 text-right font-medium">Order</th>
              <th className="px-4 py-2.5 font-medium">Supplier</th>
              <th className="px-4 py-2.5" />
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={`${row.variantId}-${row.warehouseId}`} className="border-b border-border last:border-0">
                <td className="px-3 py-2.5">
                  <input
                    type="checkbox"
                    checked={selected.has(row.variantId)}
                    onChange={() => toggle(row.variantId)}
                    aria-label={`Select ${row.sku}`}
                  />
                </td>
                <td className="px-4 py-2.5">
                  <span className="block font-mono text-xs">{row.sku}</span>
                  <span className="block truncate text-xs text-muted-foreground">
                    {row.productName}
                  </span>
                </td>
                <td className="px-4 py-2.5">{row.warehouseCode}</td>
                <td className="px-4 py-2.5 text-right tabular-nums">{row.avgDailySales}</td>
                <td className="px-4 py-2.5 text-right tabular-nums text-muted-foreground">
                  {row.leadTimeDays}d
                </td>
                <td className="px-4 py-2.5 text-right tabular-nums text-muted-foreground">
                  {row.safetyStock}
                </td>
                <td className="px-4 py-2.5 text-right tabular-nums">
                  {row.reorderPoint}
                  {row.reorderPointIsOverride && (
                    <span className="ml-1 text-xs text-muted-foreground">set</span>
                  )}
                </td>
                <td className="px-4 py-2.5 text-right tabular-nums">
                  <span className={row.belowReorderPoint ? 'text-destructive' : ''}>
                    {row.projected}
                  </span>
                </td>
                <td className="px-4 py-2.5 text-right font-medium tabular-nums">
                  {row.suggestedOrderQty > 0 ? row.suggestedOrderQty : '—'}
                </td>
                <td className="px-4 py-2.5 text-xs">
                  {row.preferredSupplierName ?? (
                    <span className="text-muted-foreground">none set</span>
                  )}
                </td>
                <td className="px-4 py-2.5 text-right">
                  <Button variant="ghost" onClick={() => setEditing(row)}>
                    Settings
                  </Button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>

        {isLoading && (
          <p className="px-4 py-10 text-center text-sm text-muted-foreground">Loading…</p>
        )}
        {!isLoading && rows.length === 0 && (
          <EmptyState
            title={onlyBelowPoint ? 'Nothing needs reordering' : 'No recommendations'}
            hint={
              onlyBelowPoint
                ? 'Untick the filter to see every variant and its reorder point.'
                : 'Recommendations need sales history and a supplier lead time.'
            }
          />
        )}
      </div>

      <ReorderSettingsForm row={editing} onClose={() => setEditing(null)} />
    </div>
  );
}

/** Per variant and warehouse. These are the inputs the table's numbers come from. */
function ReorderSettingsForm({
  row,
  onClose,
}: {
  row: ReorderRecommendation | null;
  onClose: () => void;
}) {
  const save = useReorderMutation((body: UpsertReorderSettingsBody) =>
    api.put('/api/reorder/settings', body),
  );

  const [safetyStockDays, setSafetyStockDays] = useState('');
  const [demandWindowDays, setDemandWindowDays] = useState('');
  const [leadTimeOverride, setLeadTimeOverride] = useState('');
  const [reorderPoint, setReorderPoint] = useState('');
  const [minOrderQty, setMinOrderQty] = useState('');
  const [error, setError] = useState<string | null>(null);

  // Seed from the recommendation each time a different row is opened.
  const [seededFor, setSeededFor] = useState<number | null>(null);
  if (row && seededFor !== row.variantId) {
    setSeededFor(row.variantId);
    setSafetyStockDays(String(row.safetyStockDays));
    setDemandWindowDays(String(row.demandWindowDays));
    setLeadTimeOverride('');
    setReorderPoint(row.reorderPointIsOverride ? String(row.reorderPoint) : '');
    setMinOrderQty('1');
    setError(null);
  }

  async function submit() {
    if (!row) return;
    setError(null);
    try {
      await save.mutateAsync({
        variantId: row.variantId,
        warehouseId: row.warehouseId,
        safetyStockDays: Number(safetyStockDays),
        demandWindowDays: Number(demandWindowDays),
        leadTimeDaysOverride: leadTimeOverride.trim() === '' ? null : Number(leadTimeOverride),
        reorderPoint: reorderPoint.trim() === '' ? null : Number(reorderPoint),
        minOrderQty: Number(minOrderQty) || 1,
        isActive: true,
      });
      toast.success(`Reorder settings saved for ${row.sku}`);
      setSeededFor(null);
      onClose();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not save those settings');
    }
  }

  return (
    <Drawer
      open={row !== null}
      onClose={() => {
        setSeededFor(null);
        onClose();
      }}
      title={row ? `Reorder settings — ${row.sku}` : 'Reorder settings'}
      subtitle={row ? `In ${row.warehouseCode}` : undefined}
    >
      {row && (
        <div className="space-y-4">
          <dl className="grid grid-cols-2 gap-3 rounded-md border border-border p-3 text-sm">
            <Fact label="Sold in window" value={`${row.unitsSoldInWindow} units`} />
            <Fact label="Average per day" value={row.avgDailySales} />
            <Fact label="Demand over lead time" value={String(row.demandOverLeadTime)} />
            <Fact label="Current safety stock" value={String(row.safetyStock)} />
            <Fact label="On hand" value={String(row.onHand)} />
            <Fact label="In transit" value={String(row.inTransit)} />
          </dl>

          <div className="grid gap-3 sm:grid-cols-2">
            <label className="space-y-1 text-sm">
              <span className="text-muted-foreground">Safety stock (days)</span>
              <Input
                type="number"
                min={0}
                value={safetyStockDays}
                onChange={(event) => setSafetyStockDays(event.target.value)}
                className="text-right tabular-nums"
              />
            </label>

            <label className="space-y-1 text-sm">
              <span className="text-muted-foreground">Averaging window (days)</span>
              <Input
                type="number"
                min={1}
                value={demandWindowDays}
                onChange={(event) => setDemandWindowDays(event.target.value)}
                className="text-right tabular-nums"
              />
            </label>

            <label className="space-y-1 text-sm">
              <span className="text-muted-foreground">Lead time override (days)</span>
              <Input
                type="number"
                min={0}
                value={leadTimeOverride}
                onChange={(event) => setLeadTimeOverride(event.target.value)}
                placeholder={`${row.leadTimeDays} from the supplier`}
                className="text-right tabular-nums"
              />
            </label>

            <label className="space-y-1 text-sm">
              <span className="text-muted-foreground">Minimum order quantity</span>
              <Input
                type="number"
                min={1}
                value={minOrderQty}
                onChange={(event) => setMinOrderQty(event.target.value)}
                className="text-right tabular-nums"
              />
            </label>

            <label className="space-y-1 text-sm sm:col-span-2">
              <span className="text-muted-foreground">Fixed reorder point (optional)</span>
              <Input
                type="number"
                min={0}
                value={reorderPoint}
                onChange={(event) => setReorderPoint(event.target.value)}
                placeholder="leave blank to calculate it"
                className="text-right tabular-nums"
              />
              <span className="block text-xs text-muted-foreground">
                Setting this replaces the calculation entirely.
              </span>
            </label>
          </div>

          {error && (
            <p className="rounded-md border border-destructive/40 bg-destructive/5 px-3 py-2 text-sm text-destructive">
              {error}
            </p>
          )}

          <div className="flex justify-end gap-2 border-t border-border pt-4">
            <Button onClick={onClose}>Cancel</Button>
            <Button variant="primary" disabled={save.isPending} onClick={() => void submit()}>
              Save settings
            </Button>
          </div>
        </div>
      )}
    </Drawer>
  );
}

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="tabular-nums">{value}</dd>
    </div>
  );
}

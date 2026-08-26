import { useState } from 'react';
import { PERMISSIONS, type VariantCost } from '@inventory/shared';
import { useAuth } from '@/features/auth/auth-context';
import { Badge, Button, EmptyState, Input } from '@/components/ui/primitives';
import { CostBuildUpEditor } from './cost-buildup-editor';
import { LandedCostTable } from './landed-cost-table';
import { useCostHistory, useVariantCosting } from './api';

/**
 * The costing panel for one variant.
 *
 * The two cost concepts are deliberately kept apart on screen, in separate
 * panels with their own explanatory line:
 *
 *   LANDED COST     what a unit is expected to cost to acquire (a plan)
 *   MOVING AVERAGE  what the stock on hand actually cost (the accounting truth)
 *
 * They are never summed, and the comparison between them is labelled as a
 * comparison rather than presented as a single "cost" figure.
 */
export function CostBreakdown({ variantId }: { variantId: number }) {
  const [quantity, setQuantity] = useState<number | ''>('');
  /** null = editor closed; { cost: null } = creating; { cost } = editing that one. */
  const [editing, setEditing] = useState<{ cost: VariantCost | null } | null>(null);
  const { can } = useAuth();
  const canEdit = can(PERMISSIONS.COST_WRITE);

  const { data, isLoading } = useVariantCosting(
    variantId,
    typeof quantity === 'number' && quantity > 0 ? quantity : undefined,
  );

  if (isLoading) return <p className="text-sm text-muted-foreground">Loading costs…</p>;
  if (!data) return null;

  return (
    <div className="space-y-6">
      {editing && (
        <CostBuildUpEditor
          variantId={variantId}
          existing={editing.cost}
          onClose={() => setEditing(null)}
        />
      )}

      <div className="grid gap-4 lg:grid-cols-2">
        <LandedPanel
          data={data}
          quantity={quantity}
          onQuantityChange={setQuantity}
          canEdit={canEdit && editing === null}
          onCreate={() => setEditing({ cost: null })}
          onEdit={(cost) => setEditing({ cost })}
        />
        <AveragePanel data={data} />
      </div>

      {data.comparison && (
        <section className="rounded-[var(--radius)] border border-border p-4">
          <h3 className="text-sm font-semibold">Plan versus reality</h3>
          <p className="mb-3 text-xs text-muted-foreground">
            The gap between what a unit should cost to buy today and what the stock you hold
            actually cost. This is a comparison, not a third cost figure.
          </p>
          <dl className="flex flex-wrap gap-x-8 gap-y-2 text-sm">
            <Stat label="Landed (plan)" value={data.comparison.landedUnitCost} />
            <Stat label="Average (actual)" value={data.comparison.averageUnitCost} />
            <Stat
              label="Difference"
              value={`${data.comparison.difference} (${data.comparison.differencePercent}%)`}
              tone={data.comparison.difference.startsWith('-') ? 'down' : 'up'}
            />
          </dl>
        </section>
      )}

      <CostHistory
        variantId={variantId}
        canEdit={canEdit && editing === null}
        onEdit={(cost) => setEditing({ cost })}
      />
    </div>
  );
}

function LandedPanel({
  data,
  quantity,
  onQuantityChange,
  canEdit,
  onCreate,
  onEdit,
}: {
  data: NonNullable<ReturnType<typeof useVariantCosting>['data']>;
  quantity: number | '';
  onQuantityChange: (value: number | '') => void;
  canEdit: boolean;
  onCreate: () => void;
  onEdit: (cost: VariantCost) => void;
}) {
  return (
    <section className="space-y-3 rounded-[var(--radius)] border border-border p-4">
      <header>
        <div className="flex items-center justify-between gap-3">
          <h3 className="text-sm font-semibold">Landed cost</h3>
          <div className="flex items-center gap-2">
            {canEdit && data.appliedCost && (
              <Button variant="ghost" onClick={() => onEdit(data.appliedCost as VariantCost)}>
                Edit
              </Button>
            )}
            {canEdit && <Button onClick={onCreate}>New build-up</Button>}
            <Badge tone="muted">Planning</Badge>
          </div>
        </div>
        <p className="text-xs text-muted-foreground">
          What one unit is expected to cost to acquire: the supplier price plus every cost
          component. Derived from the effective cost build-up, not from stock.
        </p>
      </header>

      {!data.landed || !data.appliedCost ? (
        <div>
          <EmptyState
            title="No cost build-up"
            hint={`Nothing is effective on ${data.asOf}. Add one to see landed cost.`}
          />
          {canEdit && (
            <div className="flex justify-center pb-4">
              <Button variant="primary" onClick={onCreate}>
                Add a cost build-up
              </Button>
            </div>
          )}
        </div>
      ) : (
        <>
          <div className="flex items-center gap-2 text-xs text-muted-foreground">
            <span>
              {data.appliedCost.supplierName ?? 'Any supplier'} · effective{' '}
              {data.appliedCost.effectiveFrom}
              {data.appliedCost.effectiveTo ? ` to ${data.appliedCost.effectiveTo}` : ' onwards'}
            </span>
          </div>

          <label className="flex items-center gap-2 text-xs text-muted-foreground">
            Quantity
            <Input
              type="number"
              min={1}
              value={quantity}
              placeholder={String(data.landed.quantity)}
              onChange={(event) =>
                onQuantityChange(event.target.value === '' ? '' : Number(event.target.value))
              }
              className="w-28"
            />
            <span>per-order components are split across this</span>
          </label>

          <LandedCostTable breakdown={data.landed} />
        </>
      )}
    </section>
  );
}

function AveragePanel({
  data,
}: {
  data: NonNullable<ReturnType<typeof useVariantCosting>['data']>;
}) {
  return (
    <section className="space-y-3 rounded-[var(--radius)] border border-border p-4">
      <header>
        <div className="flex items-center justify-between gap-3">
          <h3 className="text-sm font-semibold">Moving average cost</h3>
          <Badge tone="muted">Actual</Badge>
        </div>
        <p className="text-xs text-muted-foreground">
          What the stock you hold actually cost, recalculated on every receipt. This is the
          figure COGS is snapshotted from at dispatch — never the landed cost.
        </p>
      </header>

      {data.movingAverage.length === 0 ? (
        <EmptyState title="No stock held" hint="Receive stock to build an average cost." />
      ) : (
        <table className="w-full border-collapse text-sm">
          <thead className="text-xs text-muted-foreground">
            <tr className="border-b border-border">
              <th className="py-1.5 text-left font-medium">Warehouse</th>
              <th className="py-1.5 text-right font-medium">On hand</th>
              <th className="py-1.5 text-right font-medium">Avg cost</th>
              <th className="py-1.5 text-right font-medium">Value</th>
            </tr>
          </thead>
          <tbody>
            {data.movingAverage.map((row) => (
              <tr key={row.warehouseId} className="border-b border-border">
                <td className="py-1.5">{row.warehouseCode}</td>
                <td className="py-1.5 text-right tabular-nums">{row.onHand}</td>
                <td className="py-1.5 text-right tabular-nums">{row.avgUnitCost}</td>
                <td className="py-1.5 text-right tabular-nums">{row.stockValue}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr className="font-semibold">
              <td className="py-2" colSpan={2}>
                Weighted average
              </td>
              <td className="py-2 text-right tabular-nums" colSpan={2}>
                {data.weightedAverageUnitCost ?? '—'}
              </td>
            </tr>
          </tfoot>
        </table>
      )}
    </section>
  );
}

function CostHistory({
  variantId,
  canEdit,
  onEdit,
}: {
  variantId: number;
  canEdit: boolean;
  onEdit: (cost: VariantCost) => void;
}) {
  const { data } = useCostHistory(variantId);

  if (!data || data.data.length === 0) return null;

  return (
    <section className="space-y-2">
      <h3 className="text-sm font-semibold">Cost history</h3>
      <div className="overflow-x-auto rounded-[var(--radius)] border border-border">
        <table className="w-full border-collapse text-left text-sm">
          <thead className="border-b border-border bg-muted/40 text-xs text-muted-foreground">
            <tr>
              <th className="px-3 py-2 font-medium">Effective from</th>
              <th className="px-3 py-2 font-medium">Until</th>
              <th className="px-3 py-2 font-medium">Supplier</th>
              <th className="px-3 py-2 text-right font-medium">Supplier price</th>
              <th className="px-3 py-2 font-medium">Components</th>
              {canEdit && <th className="px-3 py-2" />}
            </tr>
          </thead>
          <tbody>
            {data.data.map((cost) => (
              <tr key={cost.id} className="border-b border-border last:border-0">
                <td className="px-3 py-2">{cost.effectiveFrom}</td>
                <td className="px-3 py-2 text-muted-foreground">
                  {cost.effectiveTo ?? 'current'}
                </td>
                <td className="px-3 py-2">{cost.supplierName ?? 'Any'}</td>
                <td className="px-3 py-2 text-right tabular-nums">{cost.supplierUnitPrice}</td>
                <td className="px-3 py-2 text-xs text-muted-foreground">
                  {cost.lines.length === 0
                    ? '—'
                    : cost.lines.map((line) => line.name).join(', ')}
                </td>
                {canEdit && (
                  <td className="px-3 py-2 text-right">
                    <Button variant="ghost" onClick={() => onEdit(cost)}>
                      Edit
                    </Button>
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function Stat({
  label,
  value,
  tone,
}: {
  label: string;
  value: string;
  tone?: 'up' | 'down';
}) {
  return (
    <div>
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd
        className={`tabular-nums ${
          tone === 'down' ? 'text-destructive' : tone === 'up' ? 'text-foreground' : ''
        }`}
      >
        {value}
      </dd>
    </div>
  );
}

import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  REPORT_GROUPINGS,
  type ContributionReport,
  type ReportGrouping,
  type SalesReport,
} from '@inventory/shared';
import { api, downloadCsv } from '@/lib/api-client';
import { Button, EmptyState, Input, Select } from '@/components/ui/primitives';

const GROUPING_LABELS: Record<ReportGrouping, string> = {
  date: 'By date',
  product: 'By product',
  variant: 'By variant',
  platform: 'By platform',
};

export function ReportsPage() {
  const [groupBy, setGroupBy] = useState<ReportGrouping>('date');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');

  const query = { groupBy, from: from || undefined, to: to || undefined };

  const { data, isLoading } = useQuery({
    queryKey: ['reports', 'sales', query],
    queryFn: () => api.get<SalesReport>('/api/reports/sales', { query }),
  });

  const { data: contribution } = useQuery({
    queryKey: ['reports', 'contribution', from, to],
    queryFn: () =>
      api.get<ContributionReport>('/api/reports/contribution', {
        query: { from: from || undefined, to: to || undefined },
      }),
  });

  return (
    <div className="space-y-5 p-8">
      <header>
        <h1 className="text-2xl font-semibold">Reports</h1>
        <p className="text-sm text-muted-foreground">
          Revenue and contribution from what actually shipped, using the COGS snapshotted at
          dispatch.
        </p>
      </header>

      <div className="flex flex-wrap items-end gap-3">
        <Select
          value={groupBy}
          onChange={(event) => setGroupBy(event.target.value as ReportGrouping)}
        >
          {REPORT_GROUPINGS.map((value) => (
            <option key={value} value={value}>
              {GROUPING_LABELS[value]}
            </option>
          ))}
        </Select>

        <label className="space-y-1 text-sm">
          <span className="text-xs text-muted-foreground">From</span>
          <Input
            type="date"
            value={from}
            onChange={(event) => setFrom(event.target.value)}
            className="w-40"
          />
        </label>

        <label className="space-y-1 text-sm">
          <span className="text-xs text-muted-foreground">To</span>
          <Input
            type="date"
            value={to}
            onChange={(event) => setTo(event.target.value)}
            className="w-40"
          />
        </label>

        <Button
          onClick={() =>
            void downloadCsv(
              '/api/reports/sales',
              { groupBy, from: from || undefined, to: to || undefined },
              `sales-by-${groupBy}.csv`,
            )
          }
        >
          Export sales CSV
        </Button>
      </div>

      {contribution && contribution.orderCount > 0 && (
        <section className="rounded-[var(--radius)] border border-border p-4">
          <div className="flex items-start justify-between gap-3">
            <h2 className="text-sm font-semibold">Reconciled contribution</h2>
            <Button
              onClick={() =>
                void downloadCsv(
                  '/api/reports/contribution',
                  { from: from || undefined, to: to || undefined },
                  'contribution.csv',
                )
              }
            >
              Export CSV
            </Button>
          </div>
          <p className="mb-3 text-xs text-muted-foreground">
            From what the platforms actually paid, not from what the fee rules predicted.
          </p>
          <dl className="flex flex-wrap gap-x-8 gap-y-2 text-sm">
            <Stat label="Orders" value={String(contribution.orderCount)} />
            <Stat label="Estimated" value={contribution.totalEstimated} />
            <Stat label="Actually paid" value={contribution.totalActual} />
            <Stat
              label="Variance"
              value={contribution.totalVariance}
              tone={contribution.totalVariance.startsWith('-') ? 'bad' : undefined}
            />
            <Stat label="COGS" value={contribution.totalCogs} />
            <Stat label="Contribution" value={contribution.totalContribution} />
            {contribution.varianceCount > 0 && (
              <Stat
                label="Outside tolerance"
                value={String(contribution.varianceCount)}
                tone="bad"
              />
            )}
          </dl>
        </section>
      )}

      <div className="overflow-x-auto rounded-[var(--radius)] border border-border">
        <table className="w-full min-w-3xl border-collapse text-left text-sm">
          <thead className="border-b border-border bg-muted/40 text-xs text-muted-foreground">
            <tr>
              <th className="px-4 py-2.5 font-medium">{GROUPING_LABELS[groupBy].slice(3)}</th>
              <th className="px-4 py-2.5 text-right font-medium">Orders</th>
              <th className="px-4 py-2.5 text-right font-medium">Units</th>
              <th className="px-4 py-2.5 text-right font-medium">Revenue</th>
              <th className="px-4 py-2.5 text-right font-medium">COGS</th>
              <th className="px-4 py-2.5 text-right font-medium">Fees</th>
              <th className="px-4 py-2.5 text-right font-medium">Contribution</th>
              <th className="px-4 py-2.5 text-right font-medium">%</th>
            </tr>
          </thead>
          <tbody>
            {data?.rows.map((row) => (
              <tr key={row.key} className="border-b border-border last:border-0">
                <td className="px-4 py-2.5">{row.label}</td>
                <td className="px-4 py-2.5 text-right tabular-nums">{row.orderCount}</td>
                <td className="px-4 py-2.5 text-right tabular-nums">{row.unitsDispatched}</td>
                <td className="px-4 py-2.5 text-right tabular-nums">{row.revenue}</td>
                <td className="px-4 py-2.5 text-right tabular-nums text-muted-foreground">
                  {row.cogs}
                </td>
                <td className="px-4 py-2.5 text-right tabular-nums text-muted-foreground">
                  {row.fees}
                </td>
                <td className="px-4 py-2.5 text-right font-medium tabular-nums">
                  {row.contribution}
                </td>
                <td className="px-4 py-2.5 text-right tabular-nums text-muted-foreground">
                  {row.contributionPercent}%
                </td>
              </tr>
            ))}
          </tbody>
          {data && data.rows.length > 0 && (
            <tfoot className="border-t-2 border-border font-semibold">
              <tr>
                <td className="px-4 py-2.5">Total</td>
                <td className="px-4 py-2.5 text-right tabular-nums">
                  {data.totals.orderCount}
                </td>
                <td className="px-4 py-2.5 text-right tabular-nums">
                  {data.totals.unitsDispatched}
                </td>
                <td className="px-4 py-2.5 text-right tabular-nums">{data.totals.revenue}</td>
                <td className="px-4 py-2.5 text-right tabular-nums">{data.totals.cogs}</td>
                <td className="px-4 py-2.5 text-right tabular-nums">{data.totals.fees}</td>
                <td className="px-4 py-2.5 text-right tabular-nums">
                  {data.totals.contribution}
                </td>
                <td className="px-4 py-2.5 text-right tabular-nums">
                  {data.totals.contributionPercent}%
                </td>
              </tr>
            </tfoot>
          )}
        </table>

        {isLoading && (
          <p className="px-4 py-10 text-center text-sm text-muted-foreground">Loading…</p>
        )}
        {!isLoading && data?.rows.length === 0 && (
          <EmptyState title="Nothing in this period" hint="Dispatch some orders to see sales." />
        )}
      </div>
    </div>
  );
}

function Stat({
  label,
  value,
  tone,
}: {
  label: string;
  value: string;
  tone?: 'bad';
}) {
  return (
    <div>
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className={`tabular-nums ${tone === 'bad' ? 'text-destructive' : ''}`}>{value}</dd>
    </div>
  );
}

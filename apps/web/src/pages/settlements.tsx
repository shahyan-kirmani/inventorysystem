import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  MATCH_STATUS_LABELS,
  type ImportResult,
  type MatchStatus,
  type OrderReconciliation,
  type Paginated,
  type Settlement,
  type SettlementLine,
} from '@inventory/shared';
import { ApiError, api } from '@/lib/api-client';
import { Badge, Button, EmptyState, Input, Select } from '@/components/ui/primitives';
import { usePlatforms } from '@/features/listings/api';

const settlementKeys = { all: ['settlement'] as const };

type Tab = 'unmatched' | 'reconciliation' | 'import';

export function SettlementsPage() {
  const [tab, setTab] = useState<Tab>('unmatched');

  return (
    <div className="space-y-5 p-8">
      <header>
        <h1 className="text-2xl font-semibold">Settlements</h1>
        <p className="text-sm text-muted-foreground">
          What the platforms actually paid, against what the fee rules predicted.
        </p>
      </header>

      <nav className="flex gap-1 border-b border-border">
        {(
          [
            ['unmatched', 'Unmatched queue'],
            ['reconciliation', 'Reconciliation'],
            ['import', 'Import a statement'],
          ] as const
        ).map(([value, label]) => (
          <button
            key={value}
            onClick={() => setTab(value)}
            className={`-mb-px border-b-2 px-4 py-2 text-sm ${
              tab === value
                ? 'border-primary font-medium text-primary'
                : 'border-transparent text-muted-foreground hover:text-foreground'
            }`}
          >
            {label}
          </button>
        ))}
      </nav>

      {tab === 'unmatched' && <UnmatchedQueue />}
      {tab === 'reconciliation' && <Reconciliation />}
      {tab === 'import' && <ImportStatement />}
    </div>
  );
}

/**
 * The unmatched queue. Nothing is force-matched on import, so every line the
 * matcher could not resolve confidently lands here for a person to decide.
 */
function UnmatchedQueue() {
  const queryClient = useQueryClient();
  const [status, setStatus] = useState<MatchStatus>('unmatched');

  const { data, isLoading } = useQuery({
    queryKey: ['settlement', 'lines', status],
    queryFn: () =>
      api.get<Paginated<SettlementLine>>('/api/settlement-lines', {
        query: { matchStatus: status, pageSize: 50 },
      }),
  });

  const match = useMutation({
    mutationFn: ({ id, orderId }: { id: number; orderId: number }) =>
      api.post(`/api/settlement-lines/${id}/match`, { orderId }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: settlementKeys.all }),
  });

  const ignore = useMutation({
    mutationFn: ({ id, note }: { id: number; note: string }) =>
      api.post(`/api/settlement-lines/${id}/ignore`, { note }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: settlementKeys.all }),
  });

  return (
    <div className="space-y-4">
      <Select value={status} onChange={(event) => setStatus(event.target.value as MatchStatus)}>
        {(Object.keys(MATCH_STATUS_LABELS) as MatchStatus[]).map((value) => (
          <option key={value} value={value}>
            {MATCH_STATUS_LABELS[value]}
          </option>
        ))}
      </Select>

      <div className="overflow-x-auto rounded-[var(--radius)] border border-border">
        <table className="w-full min-w-3xl border-collapse text-left text-sm">
          <thead className="border-b border-border bg-muted/40 text-xs text-muted-foreground">
            <tr>
              <th className="px-4 py-2.5 font-medium">External order</th>
              <th className="px-4 py-2.5 font-medium">Type</th>
              <th className="px-4 py-2.5 font-medium">Posted</th>
              <th className="px-4 py-2.5 text-right font-medium">Gross</th>
              <th className="px-4 py-2.5 text-right font-medium">Fees</th>
              <th className="px-4 py-2.5 text-right font-medium">Net</th>
              <th className="px-4 py-2.5 font-medium">Order</th>
              <th className="px-4 py-2.5" />
            </tr>
          </thead>
          <tbody>
            {data?.data.map((line) => (
              <tr key={line.id} className="border-b border-border last:border-0">
                <td className="px-4 py-2.5 font-mono text-xs">
                  {line.externalOrderId ?? '—'}
                </td>
                <td className="px-4 py-2.5 text-xs text-muted-foreground">
                  {line.lineType ?? '—'}
                </td>
                <td className="px-4 py-2.5 text-xs text-muted-foreground">
                  {line.postedAt ?? '—'}
                </td>
                <td className="px-4 py-2.5 text-right tabular-nums">{line.grossAmount}</td>
                <td className="px-4 py-2.5 text-right tabular-nums text-muted-foreground">
                  {line.feeAmount}
                </td>
                <td
                  className={`px-4 py-2.5 text-right font-medium tabular-nums ${
                    line.netAmount.startsWith('-') ? 'text-destructive' : ''
                  }`}
                >
                  {line.netAmount}
                </td>
                <td className="px-4 py-2.5 font-mono text-xs">{line.orderNumber ?? '—'}</td>
                <td className="px-4 py-2.5 text-right">
                  {line.matchStatus === 'unmatched' && (
                    <div className="flex justify-end gap-1">
                      <Button
                        variant="ghost"
                        onClick={() => {
                          const orderId = window.prompt('Attach to which order id?');
                          if (!orderId) return;
                          match
                            .mutateAsync({ id: line.id, orderId: Number(orderId) })
                            .then(() => toast.success('Matched'))
                            .catch((err: unknown) =>
                              toast.error(
                                err instanceof ApiError ? err.message : 'Could not match',
                              ),
                            );
                        }}
                      >
                        Match
                      </Button>
                      <Button
                        variant="ghost"
                        onClick={() => {
                          const note = window.prompt('Why is this line not order related?');
                          if (!note) return;
                          ignore
                            .mutateAsync({ id: line.id, note })
                            .then(() => toast.success('Ignored'))
                            .catch(() => toast.error('Could not ignore'));
                        }}
                      >
                        Ignore
                      </Button>
                    </div>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>

        {isLoading && (
          <p className="px-4 py-10 text-center text-sm text-muted-foreground">Loading…</p>
        )}
        {!isLoading && data?.data.length === 0 && (
          <EmptyState
            title="Nothing here"
            hint="Every imported line has been attributed to an order."
          />
        )}
      </div>
    </div>
  );
}

function Reconciliation() {
  const [onlyVariances, setOnlyVariances] = useState(true);

  const { data, isLoading } = useQuery({
    queryKey: ['settlement', 'reconciliation', onlyVariances],
    queryFn: () =>
      api.get<Paginated<OrderReconciliation>>('/api/reconciliation', {
        query: { onlyVariances: onlyVariances ? 'true' : 'false', pageSize: 50 },
      }),
  });

  return (
    <div className="space-y-4">
      <label className="flex items-center gap-2 text-sm text-muted-foreground">
        <input
          type="checkbox"
          checked={onlyVariances}
          onChange={(event) => setOnlyVariances(event.target.checked)}
        />
        Only orders outside tolerance
      </label>

      <div className="overflow-x-auto rounded-[var(--radius)] border border-border">
        <table className="w-full min-w-3xl border-collapse text-left text-sm">
          <thead className="border-b border-border bg-muted/40 text-xs text-muted-foreground">
            <tr>
              <th className="px-4 py-2.5 font-medium">Order</th>
              <th className="px-4 py-2.5 font-medium">Platform</th>
              <th className="px-4 py-2.5 text-right font-medium">Estimated</th>
              <th className="px-4 py-2.5 text-right font-medium">Actual</th>
              <th className="px-4 py-2.5 text-right font-medium">Variance</th>
              <th className="px-4 py-2.5 text-right font-medium">Lines</th>
              <th className="px-4 py-2.5 text-right font-medium">COGS</th>
              <th className="px-4 py-2.5 text-right font-medium">Contribution</th>
            </tr>
          </thead>
          <tbody>
            {data?.data.map((row) => (
              <tr key={row.orderId} className="border-b border-border last:border-0">
                <td className="px-4 py-2.5 font-mono text-xs">{row.orderNumber}</td>
                <td className="px-4 py-2.5">{row.platformCode}</td>
                <td className="px-4 py-2.5 text-right tabular-nums text-muted-foreground">
                  {row.estimatedSettlement}
                </td>
                <td className="px-4 py-2.5 text-right tabular-nums">{row.actualSettlement}</td>
                <td
                  className={`px-4 py-2.5 text-right tabular-nums ${
                    row.withinTolerance ? 'text-muted-foreground' : 'text-destructive'
                  }`}
                >
                  {row.variance}
                  {!row.withinTolerance && <span className="ml-1 text-xs">!</span>}
                </td>
                <td className="px-4 py-2.5 text-right tabular-nums">{row.lineCount}</td>
                <td className="px-4 py-2.5 text-right tabular-nums text-muted-foreground">
                  {row.totalCogs}
                </td>
                <td className="px-4 py-2.5 text-right font-medium tabular-nums">
                  {row.contribution}
                </td>
              </tr>
            ))}
          </tbody>
        </table>

        {isLoading && (
          <p className="px-4 py-10 text-center text-sm text-muted-foreground">Loading…</p>
        )}
        {!isLoading && data?.data.length === 0 && (
          <EmptyState
            title={onlyVariances ? 'Every order settled within tolerance' : 'Nothing reconciled yet'}
            hint={onlyVariances ? undefined : 'Import a statement to reconcile against.'}
          />
        )}
      </div>
    </div>
  );
}

function ImportStatement() {
  const queryClient = useQueryClient();
  const { data: platforms } = usePlatforms();

  const [platformId, setPlatformId] = useState<number | undefined>();
  const [reference, setReference] = useState('');
  const [csv, setCsv] = useState('');
  const [result, setResult] = useState<ImportResult | null>(null);

  const { data: settlements } = useQuery({
    queryKey: ['settlement', 'statements'],
    queryFn: () =>
      api.get<Paginated<Settlement>>('/api/settlements', { query: { pageSize: 20 } }),
  });

  const importMutation = useMutation({
    mutationFn: (dryRun: boolean) =>
      api.post<ImportResult>('/api/settlements/import', {
        platformId,
        reference,
        csv,
        dryRun,
      }),
    onSuccess: (data) => {
      setResult(data);
      if (!data.dryRun) {
        void queryClient.invalidateQueries({ queryKey: settlementKeys.all });
        toast.success(`${data.rowsImported} rows imported, ${data.autoMatched} matched`);
      }
    },
    onError: (err: unknown) =>
      toast.error(err instanceof ApiError ? err.message : 'Import failed'),
  });

  const ready = platformId !== undefined && reference.trim() !== '' && csv.trim() !== '';

  return (
    <div className="space-y-4">
      <div className="space-y-3 rounded-[var(--radius)] border border-border p-4">
        <p className="text-xs text-muted-foreground">
          Paste the statement CSV. The format is detected from the headers, or the platform's
          mapper is used. Preview first — an import that mis-maps a column mis-states the payout.
        </p>

        <div className="flex flex-wrap gap-3">
          <Select
            value={platformId ?? ''}
            onChange={(event) =>
              setPlatformId(event.target.value ? Number(event.target.value) : undefined)
            }
          >
            <option value="">Choose a platform</option>
            {platforms?.map((platform) => (
              <option key={platform.id} value={platform.id}>
                {platform.name}
              </option>
            ))}
          </Select>

          <Input
            value={reference}
            onChange={(event) => setReference(event.target.value)}
            placeholder="Your reference, e.g. JUN-2026-W1"
            className="w-64"
          />
        </div>

        <textarea
          value={csv}
          onChange={(event) => {
            setCsv(event.target.value);
            setResult(null);
          }}
          rows={8}
          placeholder="Order ID,Total revenue,Total fees,Total settlement amount..."
          className="w-full rounded-md border border-border bg-background p-3 font-mono text-xs outline-none focus:border-primary"
        />

        <div className="flex gap-2">
          <Button
            disabled={!ready || importMutation.isPending}
            onClick={() => importMutation.mutate(true)}
          >
            Preview
          </Button>
          <Button
            variant="primary"
            disabled={!ready || result === null || importMutation.isPending}
            onClick={() => importMutation.mutate(false)}
          >
            Import
          </Button>
        </div>

        {result && (
          <div className="space-y-1 rounded-md border border-border p-3 text-sm">
            <p>
              Mapper <span className="font-mono text-xs">{result.mapper}</span> ·{' '}
              {result.rowsParsed} rows parsed · {result.rowsImported} usable ·{' '}
              {result.autoMatched} auto-matched · {result.unmatched} unmatched
            </p>
            {result.skipped.length > 0 && (
              <p className="text-xs text-muted-foreground">
                {result.skipped.length} rows skipped: {result.skipped[0]!.reason}
              </p>
            )}
            {result.flaggedVariances.length > 0 && (
              <p className="text-xs text-destructive">
                {result.flaggedVariances.length} orders settled outside tolerance.
              </p>
            )}
          </div>
        )}
      </div>

      {settlements && settlements.data.length > 0 && (
        <div className="overflow-x-auto rounded-[var(--radius)] border border-border">
          <table className="w-full border-collapse text-left text-sm">
            <thead className="border-b border-border bg-muted/40 text-xs text-muted-foreground">
              <tr>
                <th className="px-4 py-2.5 font-medium">Reference</th>
                <th className="px-4 py-2.5 font-medium">Platform</th>
                <th className="px-4 py-2.5 text-right font-medium">Rows</th>
                <th className="px-4 py-2.5 text-right font-medium">Matched</th>
                <th className="px-4 py-2.5 text-right font-medium">Unmatched</th>
                <th className="px-4 py-2.5 text-right font-medium">Imported total</th>
                <th className="px-4 py-2.5 text-right font-medium">Stated</th>
              </tr>
            </thead>
            <tbody>
              {settlements.data.map((statement) => (
                <tr key={statement.id} className="border-b border-border last:border-0">
                  <td className="px-4 py-2.5 font-mono text-xs">{statement.reference}</td>
                  <td className="px-4 py-2.5">{statement.platformCode}</td>
                  <td className="px-4 py-2.5 text-right tabular-nums">{statement.rowCount}</td>
                  <td className="px-4 py-2.5 text-right tabular-nums">
                    {statement.matchedCount}
                  </td>
                  <td className="px-4 py-2.5 text-right tabular-nums">
                    {statement.unmatchedCount > 0 ? (
                      <Badge tone="warning">{statement.unmatchedCount}</Badge>
                    ) : (
                      0
                    )}
                  </td>
                  <td className="px-4 py-2.5 text-right tabular-nums">
                    {statement.importedTotal}
                  </td>
                  <td className="px-4 py-2.5 text-right tabular-nums text-muted-foreground">
                    {statement.statedTotal ?? '—'}
                    {statement.totalVariance && statement.totalVariance !== '0.0000' && (
                      <span className="ml-1 text-xs text-destructive">
                        ({statement.totalVariance})
                      </span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

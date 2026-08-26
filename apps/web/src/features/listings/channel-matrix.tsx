import { LISTING_STATUS_LABELS, type ListingStatus } from '@inventory/shared';
import { Badge, EmptyState } from '@/components/ui/primitives';
import { useChannelMatrix } from './api';

const STATUS_TONE: Record<ListingStatus, 'neutral' | 'muted' | 'warning'> = {
  draft: 'muted',
  active: 'neutral',
  paused: 'warning',
  ended: 'muted',
};

/**
 * The channel matrix: every platform a variant sells on, side by side, with the
 * margin each price earns against landed cost.
 *
 * The margin here is BEFORE platform fees — a TikTok price and a website price
 * showing the same margin are not equally profitable, because the marketplace
 * takes a cut. Fee rules arrive in phase 8; until then the heading says so
 * plainly rather than letting the number be mistaken for contribution.
 */
export function ChannelMatrix({ variantId }: { variantId: number }) {
  const { data, isLoading } = useChannelMatrix(variantId);

  if (isLoading) return <p className="text-sm text-muted-foreground">Loading channels…</p>;
  if (!data) return null;

  return (
    <section className="space-y-3">
      <header>
        <div className="flex items-center justify-between gap-3">
          <h3 className="text-sm font-semibold">Channels</h3>
          <Badge tone="warning">Margin before fees</Badge>
        </div>
        <p className="text-xs text-muted-foreground">
          Measured against landed cost of{' '}
          <span className="tabular-nums text-foreground">
            {data.landedUnitCost ?? '—'}
          </span>
          {data.landedUnitCost === null && ' (no cost build-up covers this variant)'}
          . Platform fees are not deducted yet, so these are not contribution figures.
        </p>
      </header>

      {data.rows.length === 0 ? (
        <EmptyState
          title="Not listed anywhere"
          hint="Add a listing to sell this variant on a platform."
        />
      ) : (
        <div className="overflow-x-auto rounded-[var(--radius)] border border-border">
          <table className="w-full border-collapse text-left text-sm">
            <thead className="border-b border-border bg-muted/40 text-xs text-muted-foreground">
              <tr>
                <th className="px-3 py-2 font-medium">Platform</th>
                <th className="px-3 py-2 font-medium">Status</th>
                <th className="px-3 py-2 font-medium">Platform SKU</th>
                <th className="px-3 py-2 text-right font-medium">Price</th>
                <th className="px-3 py-2 text-right font-medium">Margin</th>
                <th className="px-3 py-2 text-right font-medium">Margin %</th>
                <th className="px-3 py-2 text-right font-medium">Markup %</th>
              </tr>
            </thead>
            <tbody>
              {data.rows.map((row) => (
                <tr key={row.listingId} className="border-b border-border last:border-0">
                  <td className="px-3 py-2">
                    {row.url ? (
                      <a
                        href={row.url}
                        target="_blank"
                        rel="noreferrer"
                        className="text-primary underline"
                      >
                        {row.platformName}
                      </a>
                    ) : (
                      row.platformName
                    )}
                  </td>
                  <td className="px-3 py-2">
                    <Badge tone={STATUS_TONE[row.status]}>
                      {LISTING_STATUS_LABELS[row.status]}
                    </Badge>
                  </td>
                  <td className="px-3 py-2 font-mono text-xs text-muted-foreground">
                    {row.platformSku ?? row.externalListingId ?? '—'}
                  </td>
                  <td className="px-3 py-2 text-right tabular-nums">
                    {row.price}
                    <span className="ml-1 text-xs text-muted-foreground">{row.currency}</span>
                  </td>
                  <td
                    className={`px-3 py-2 text-right tabular-nums ${
                      row.marginBeforeFees?.startsWith('-') ? 'text-destructive' : ''
                    }`}
                  >
                    {row.currencyMismatch ? (
                      <span
                        className="text-xs text-muted-foreground"
                        title={`Priced in ${row.currency} but costed in ${data.landedCostCurrency}`}
                      >
                        currency mismatch
                      </span>
                    ) : (
                      (row.marginBeforeFees ?? '—')
                    )}
                  </td>
                  <td className="px-3 py-2 text-right tabular-nums text-muted-foreground">
                    {row.marginPercentBeforeFees === null
                      ? '—'
                      : `${row.marginPercentBeforeFees}%`}
                  </td>
                  <td className="px-3 py-2 text-right tabular-nums text-muted-foreground">
                    {row.markupPercent === null ? '—' : `${row.markupPercent}%`}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {data.weightedAverageUnitCost && (
        <p className="text-xs text-muted-foreground">
          For reference, the stock on hand actually cost{' '}
          <span className="tabular-nums text-foreground">
            {data.weightedAverageUnitCost}
          </span>{' '}
          per unit. Margins above use landed cost, not this figure.
        </p>
      )}
    </section>
  );
}

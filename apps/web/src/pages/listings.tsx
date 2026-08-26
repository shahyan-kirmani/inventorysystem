import { useState } from 'react';
import { toast } from 'sonner';
import {
  LISTING_STATUSES,
  LISTING_STATUS_LABELS,
  PERMISSIONS,
  PLATFORM_KIND_LABELS,
  type BulkPriceUpdateResult,
  type Listing,
  type ListingStatus,
} from '@inventory/shared';
import { ApiError } from '@/lib/api-client';
import { Badge, Button, EmptyState, Input, Select } from '@/components/ui/primitives';
import { ListingForm, PlatformForm } from '@/features/listings/listing-forms';
import { useAuth } from '@/features/auth/auth-context';
import { useDebounced } from '@/lib/use-debounced';
import { useBulkPrice, useListings, usePlatforms } from '@/features/listings/api';

const STATUS_TONE: Record<ListingStatus, 'neutral' | 'muted' | 'warning'> = {
  draft: 'muted',
  active: 'neutral',
  paused: 'warning',
  ended: 'muted',
};

export function ListingsPage() {
  const [search, setSearch] = useState('');
  const [platformId, setPlatformId] = useState<number | undefined>();
  const [status, setStatus] = useState<ListingStatus | ''>('');
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [platformFormOpen, setPlatformFormOpen] = useState(false);
  /** null = closed, 'new' = create, a listing = edit it. */
  const [listingForm, setListingForm] = useState<Listing | 'new' | null>(null);
  const { can } = useAuth();
  const mayWrite = can(PERMISSIONS.LISTING_WRITE);

  const debouncedSearch = useDebounced(search, 300);
  const { data: platforms } = usePlatforms();
  const { data, isLoading } = useListings({
    page,
    pageSize: 25,
    search: debouncedSearch,
    platformId,
    status: status || undefined,
  });

  function toggle(id: number) {
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  return (
    <div className="space-y-5 p-8">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold">Listings</h1>
          <p className="text-sm text-muted-foreground">
            What is offered where, and at what price. Order lines default to the price here.
          </p>
        </div>

        {mayWrite && (
          <div className="flex gap-2">
            <Button onClick={() => setPlatformFormOpen(true)}>New platform</Button>
            <Button variant="primary" onClick={() => setListingForm('new')}>
              New listing
            </Button>
          </div>
        )}
      </header>

      <div className="flex flex-wrap items-center gap-3">
        <div className="min-w-56 flex-1">
          <Input
            value={search}
            onChange={(event) => {
              setSearch(event.target.value);
              setPage(1);
            }}
            placeholder="Search SKU, product or platform SKU…"
          />
        </div>

        <Select
          value={platformId ?? ''}
          onChange={(event) => {
            setPlatformId(event.target.value ? Number(event.target.value) : undefined);
            setPage(1);
          }}
        >
          <option value="">All platforms</option>
          {platforms?.map((platform) => (
            <option key={platform.id} value={platform.id}>
              {platform.name} ({PLATFORM_KIND_LABELS[platform.kind]})
            </option>
          ))}
        </Select>

        <Select
          value={status}
          onChange={(event) => {
            setStatus(event.target.value as ListingStatus | '');
            setPage(1);
          }}
        >
          <option value="">All statuses</option>
          {LISTING_STATUSES.map((value) => (
            <option key={value} value={value}>
              {LISTING_STATUS_LABELS[value]}
            </option>
          ))}
        </Select>
      </div>

      {selected.size > 0 && (
        <BulkPricePanel
          listingIds={[...selected]}
          onDone={() => setSelected(new Set())}
        />
      )}

      <div className="overflow-x-auto rounded-[var(--radius)] border border-border">
        <table className="w-full min-w-3xl border-collapse text-left text-sm">
          <thead className="border-b border-border bg-muted/40 text-xs text-muted-foreground">
            <tr>
              <th className="w-10 px-3 py-2.5" />
              <th className="px-4 py-2.5 font-medium">SKU</th>
              <th className="px-4 py-2.5 font-medium">Product</th>
              <th className="px-4 py-2.5 font-medium">Platform</th>
              <th className="px-4 py-2.5 font-medium">Platform SKU</th>
              <th className="px-4 py-2.5 font-medium">Status</th>
              <th className="px-4 py-2.5 text-right font-medium">Price</th>
              <th className="px-4 py-2.5" />
            </tr>
          </thead>
          <tbody>
            {data?.data.map((listing) => (
              <tr
                key={listing.id}
                className="border-b border-border last:border-0 hover:bg-muted/40"
              >
                <td className="px-3 py-2.5">
                  <input
                    type="checkbox"
                    checked={selected.has(listing.id)}
                    onChange={() => toggle(listing.id)}
                    aria-label={`Select ${listing.sku} on ${listing.platformCode}`}
                  />
                </td>
                <td className="px-4 py-2.5 font-mono text-xs">{listing.sku}</td>
                <td className="px-4 py-2.5">{listing.productName}</td>
                <td className="px-4 py-2.5">{listing.platformName}</td>
                <td className="px-4 py-2.5 font-mono text-xs text-muted-foreground">
                  {listing.platformSku ?? listing.externalListingId ?? '—'}
                </td>
                <td className="px-4 py-2.5">
                  <Badge tone={STATUS_TONE[listing.status]}>
                    {LISTING_STATUS_LABELS[listing.status]}
                  </Badge>
                </td>
                <td className="px-4 py-2.5 text-right tabular-nums">
                  {listing.price}
                  <span className="ml-1 text-xs text-muted-foreground">{listing.currency}</span>
                </td>
                <td className="px-4 py-2.5 text-right">
                  {mayWrite && (
                    <Button variant="ghost" onClick={() => setListingForm(listing)}>
                      Edit
                    </Button>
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
          <EmptyState title="No listings" hint="List a variant on a platform to sell it." />
        )}
      </div>

      <PlatformForm open={platformFormOpen} onClose={() => setPlatformFormOpen(false)} />
      <ListingForm
        open={listingForm !== null}
        listing={listingForm === 'new' ? null : listingForm}
        onClose={() => setListingForm(null)}
      />

      <div className="flex items-center justify-end gap-3 text-sm">
        <span className="text-muted-foreground">
          Page {data?.meta.page ?? 1} of {data?.meta.totalPages ?? 1}
        </span>
        <Button disabled={(data?.meta.page ?? 1) <= 1} onClick={() => setPage((p) => p - 1)}>
          Previous
        </Button>
        <Button
          disabled={(data?.meta.page ?? 1) >= (data?.meta.totalPages ?? 1)}
          onClick={() => setPage((p) => p + 1)}
        >
          Next
        </Button>
      </div>
    </div>
  );
}

/**
 * Bulk repricing always previews first. A mistyped percentage applied across
 * every listing is expensive to undo, so the plan is shown before it commits.
 */
function BulkPricePanel({
  listingIds,
  onDone,
}: {
  listingIds: number[];
  onDone: () => void;
}) {
  const [mode, setMode] = useState<'price' | 'adjustPercent' | 'adjustAmount'>('adjustPercent');
  const [value, setValue] = useState('');
  const [minPrice, setMinPrice] = useState('');
  const [preview, setPreview] = useState<BulkPriceUpdateResult | null>(null);
  const bulk = useBulkPrice();

  function body(dryRun: boolean) {
    return {
      listingIds,
      dryRun,
      minPrice: minPrice || undefined,
      ...(mode === 'adjustPercent'
        ? { adjustPercent: Number(value) }
        : mode === 'price'
          ? { price: value }
          : { adjustAmount: value }),
    };
  }

  async function run(dryRun: boolean) {
    try {
      const result = await bulk.mutateAsync(body(dryRun) as never);
      if (dryRun) {
        setPreview(result);
      } else {
        toast.success(`${result.updated} listing prices updated`);
        setPreview(null);
        setValue('');
        onDone();
      }
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : 'Could not update prices');
    }
  }

  return (
    <section className="space-y-3 rounded-[var(--radius)] border border-border p-4">
      <h2 className="text-sm font-medium">
        Reprice {listingIds.length} listing{listingIds.length === 1 ? '' : 's'}
      </h2>

      <div className="flex flex-wrap items-end gap-3">
        <label className="space-y-1 text-sm">
          <span className="text-xs text-muted-foreground">Mode</span>
          <Select
            value={mode}
            onChange={(event) => {
              setMode(event.target.value as typeof mode);
              setPreview(null);
            }}
            className="block"
          >
            <option value="adjustPercent">Adjust by %</option>
            <option value="adjustAmount">Adjust by amount</option>
            <option value="price">Set exact price</option>
          </Select>
        </label>

        <label className="space-y-1 text-sm">
          <span className="text-xs text-muted-foreground">
            {mode === 'adjustPercent' ? 'Percent' : 'Amount'}
          </span>
          <Input
            value={value}
            onChange={(event) => {
              setValue(event.target.value);
              setPreview(null);
            }}
            placeholder={mode === 'adjustPercent' ? '10' : '19.9900'}
            className="w-32"
          />
        </label>

        <label className="space-y-1 text-sm">
          <span className="text-xs text-muted-foreground">Never below</span>
          <Input
            value={minPrice}
            onChange={(event) => setMinPrice(event.target.value)}
            placeholder="optional"
            className="w-32"
          />
        </label>

        <Button disabled={!value || bulk.isPending} onClick={() => void run(true)}>
          Preview
        </Button>
        <Button
          variant="primary"
          disabled={preview === null || bulk.isPending}
          onClick={() => void run(false)}
        >
          Apply
        </Button>
      </div>

      {preview && (
        <div className="max-h-64 overflow-y-auto rounded-md border border-border">
          <table className="w-full border-collapse text-sm">
            <thead className="bg-muted/40 text-xs text-muted-foreground">
              <tr>
                <th className="px-3 py-1.5 text-left font-medium">SKU</th>
                <th className="px-3 py-1.5 text-left font-medium">Platform</th>
                <th className="px-3 py-1.5 text-right font-medium">From</th>
                <th className="px-3 py-1.5 text-right font-medium">To</th>
              </tr>
            </thead>
            <tbody>
              {preview.changes.map((change) => (
                <tr key={change.listingId} className="border-t border-border">
                  <td className="px-3 py-1.5 font-mono text-xs">{change.sku}</td>
                  <td className="px-3 py-1.5 text-xs">{change.platformCode}</td>
                  <td className="px-3 py-1.5 text-right tabular-nums text-muted-foreground">
                    {change.oldPrice}
                  </td>
                  <td className="px-3 py-1.5 text-right tabular-nums">
                    {change.newPrice}
                    {change.clampedToMinimum && (
                      <span className="ml-1 text-xs text-muted-foreground">(min)</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import {
  LISTING_STATUSES,
  PLATFORM_KINDS,
  PLATFORM_KIND_LABELS,
  type Listing,
  type ListingStatus,
  type PlatformKind,
  type VariantSearchRow,
} from '@inventory/shared';
import { ApiError } from '@/lib/api-client';
import { Button, Drawer, Input, Select } from '@/components/ui/primitives';
import { VariantPicker } from '@/features/catalog/variant-picker';
import { useCreateListing, useCreatePlatform, usePlatforms, useUpdateListing } from './api';

/* --------------------------------------------------------------- platform */

/**
 * A platform is a sales channel: TikTok Shop, eBay, your own website. Orders,
 * listings and fee rules all hang off one, so this is usually the first thing
 * set up after warehouses.
 */
export function PlatformForm({ open, onClose }: { open: boolean; onClose: () => void }) {
  const create = useCreatePlatform();
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [kind, setKind] = useState<PlatformKind>('marketplace');
  const [currency, setCurrency] = useState('GBP');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setCode('');
    setName('');
    setKind('marketplace');
    setCurrency('GBP');
    setError(null);
  }, [open]);

  async function submit() {
    setError(null);
    try {
      await create.mutateAsync({
        code: code.trim().toUpperCase(),
        name: name.trim(),
        kind,
        currency: currency.trim().toUpperCase(),
        sortOrder: 0,
      });
      toast.success(`${name.trim()} added`);
      onClose();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not add that platform');
    }
  }

  const valid =
    /^[A-Z0-9_-]{2,32}$/.test(code.trim().toUpperCase()) &&
    name.trim().length > 0 &&
    currency.trim().length === 3;

  return (
    <Drawer
      open={open}
      onClose={onClose}
      title="New platform"
      subtitle="A sales channel. Orders and listings both point at one."
    >
      <div className="space-y-4">
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="space-y-1 text-sm">
            <span className="text-muted-foreground">Code</span>
            <Input
              value={code}
              onChange={(event) => setCode(event.target.value.toUpperCase())}
              placeholder="TIKTOK"
            />
          </label>

          <label className="space-y-1 text-sm">
            <span className="text-muted-foreground">Name</span>
            <Input
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder="TikTok Shop"
            />
          </label>

          <label className="space-y-1 text-sm">
            <span className="text-muted-foreground">Kind</span>
            <Select
              value={kind}
              onChange={(event) => setKind(event.target.value as PlatformKind)}
              className="w-full"
            >
              {PLATFORM_KINDS.map((k) => (
                <option key={k} value={k}>
                  {PLATFORM_KIND_LABELS[k]}
                </option>
              ))}
            </Select>
          </label>

          <label className="space-y-1 text-sm">
            <span className="text-muted-foreground">Currency</span>
            <Input
              value={currency}
              maxLength={3}
              onChange={(event) => setCurrency(event.target.value.toUpperCase())}
              className="w-24"
            />
          </label>
        </div>

        {error && <FormError message={error} />}

        <div className="flex justify-end gap-2 border-t border-border pt-4">
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" disabled={!valid || create.isPending} onClick={() => void submit()}>
            Add platform
          </Button>
        </div>
      </div>
    </Drawer>
  );
}

/* ---------------------------------------------------------------- listing */

/**
 * A listing is one variant on one platform at one price — the thing order entry
 * defaults a line price from. The same variant carries a different price per
 * platform, which is how the commission gets covered.
 */
export function ListingForm({
  open,
  listing,
  onClose,
}: {
  open: boolean;
  /** Null to create; a listing to edit its price and status. */
  listing: Listing | null;
  onClose: () => void;
}) {
  const isEdit = listing !== null;
  const { data: platforms } = usePlatforms();
  const create = useCreateListing();
  const update = useUpdateListing();

  const [platformId, setPlatformId] = useState<number | ''>('');
  const [variant, setVariant] = useState<VariantSearchRow | null>(null);
  const [price, setPrice] = useState('');
  const [status, setStatus] = useState<ListingStatus>('active');
  const [externalListingId, setExternalListingId] = useState('');
  const [title, setTitle] = useState('');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setError(null);

    if (listing) {
      setPlatformId(listing.platformId);
      setVariant(null);
      setPrice(listing.price);
      setStatus(listing.status);
      setExternalListingId(listing.externalListingId ?? '');
      setTitle(listing.title ?? '');
      return;
    }

    setPlatformId('');
    setVariant(null);
    setPrice('');
    setStatus('active');
    setExternalListingId('');
    setTitle('');
  }, [open, listing]);

  async function submit() {
    setError(null);
    try {
      if (isEdit && listing) {
        await update.mutateAsync({
          id: listing.id,
          body: {
            price: Number(price).toFixed(4),
            status,
            externalListingId: externalListingId.trim() || null,
            title: title.trim() || null,
          },
        });
        toast.success('Listing updated');
      } else {
        await create.mutateAsync({
          variantId: variant!.id,
          platformId: Number(platformId),
          price: Number(price).toFixed(4),
          status,
          externalListingId: externalListingId.trim() || null,
          title: title.trim() || null,
        });
        toast.success(`${variant!.sku} listed`);
      }
      onClose();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not save that listing');
    }
  }

  const valid = (isEdit || (platformId !== '' && variant !== null)) && price.trim() !== '';
  const busy = create.isPending || update.isPending;

  return (
    <Drawer
      open={open}
      onClose={onClose}
      title={isEdit ? 'Edit listing' : 'New listing'}
      subtitle={
        isEdit
          ? `${listing.sku} on ${listing.platformName}`
          : 'One variant, one platform, one price.'
      }
    >
      <div className="space-y-4">
        {!isEdit && (
          <>
            <label className="block space-y-1 text-sm">
              <span className="text-muted-foreground">Platform</span>
              <Select
                value={platformId}
                onChange={(event) =>
                  setPlatformId(event.target.value ? Number(event.target.value) : '')
                }
                className="w-full"
              >
                <option value="">Choose…</option>
                {platforms?.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} ({p.currency})
                  </option>
                ))}
              </Select>
            </label>

            <div className="space-y-1 text-sm">
              <span className="text-muted-foreground">Variant</span>
              {variant ? (
                <div className="flex items-center justify-between rounded-md border border-border px-3 py-2">
                  <span>
                    <span className="block font-mono text-xs">{variant.sku}</span>
                    <span className="block text-xs text-muted-foreground">
                      {variant.productName}
                    </span>
                  </span>
                  <Button variant="ghost" onClick={() => setVariant(null)}>
                    Change
                  </Button>
                </div>
              ) : (
                <VariantPicker
                  platformId={platformId === '' ? undefined : Number(platformId)}
                  onSelect={(picked) => {
                    setVariant(picked);
                    // Already listed here? Show that price rather than a blank.
                    if (picked.listingPrice) setPrice(picked.listingPrice);
                  }}
                />
              )}
              {variant?.listingId && (
                <span className="block text-xs text-destructive">
                  This variant already has a listing on that platform — edit it instead.
                </span>
              )}
            </div>
          </>
        )}

        <div className="grid gap-3 sm:grid-cols-2">
          <label className="space-y-1 text-sm">
            <span className="text-muted-foreground">Price</span>
            <Input
              type="number"
              step="0.01"
              min={0}
              value={price}
              onChange={(event) => setPrice(event.target.value)}
              placeholder="0.00"
              className="text-right tabular-nums"
            />
          </label>

          <label className="space-y-1 text-sm">
            <span className="text-muted-foreground">Status</span>
            <Select
              value={status}
              onChange={(event) => setStatus(event.target.value as ListingStatus)}
              className="w-full"
            >
              {LISTING_STATUSES.map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </Select>
          </label>

          <label className="space-y-1 text-sm">
            <span className="text-muted-foreground">Their listing id</span>
            <Input
              value={externalListingId}
              onChange={(event) => setExternalListingId(event.target.value)}
            />
          </label>

          <label className="space-y-1 text-sm">
            <span className="text-muted-foreground">Title on the platform</span>
            <Input value={title} onChange={(event) => setTitle(event.target.value)} />
          </label>
        </div>

        {error && <FormError message={error} />}

        <div className="flex justify-end gap-2 border-t border-border pt-4">
          <Button onClick={onClose}>Cancel</Button>
          <Button
            variant="primary"
            disabled={!valid || busy || Boolean(variant?.listingId)}
            onClick={() => void submit()}
          >
            {isEdit ? 'Save listing' : 'Add listing'}
          </Button>
        </div>
      </div>
    </Drawer>
  );
}

function FormError({ message }: { message: string }) {
  return (
    <p className="rounded-md border border-destructive/40 bg-destructive/5 px-3 py-2 text-sm text-destructive">
      {message}
    </p>
  );
}

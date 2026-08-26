import { useState } from 'react';
import type { ProductVariant } from '@inventory/shared';
import { toast } from 'sonner';
import { ApiError } from '@/lib/api-client';
import { Badge, Button, Drawer, EmptyState, Input } from '@/components/ui/primitives';
import { CostBreakdown } from '@/features/costing/cost-breakdown';
import { ChannelMatrix } from '@/features/listings/channel-matrix';
import { useAddVariant, useArchiveVariant, useGenerateVariants, useProduct } from './api';

/**
 * Variant drawer: every variant of one product, with archive/restore.
 * Archived variants are shown here (this is history, not a picker) but greyed.
 */
export function VariantDrawer({
  productId,
  onClose,
}: {
  productId: number | null;
  onClose: () => void;
}) {
  const { data: product, isLoading } = useProduct(productId);
  const archive = useArchiveVariant(productId ?? 0);
  const [busyId, setBusyId] = useState<number | null>(null);
  /** Which variant's costing panel is expanded, if any. */
  const [costsFor, setCostsFor] = useState<number | null>(null);
  /** Which add-variant panel is showing, if any. */
  const [adding, setAdding] = useState<'single' | 'generate' | null>(null);

  const addVariant = useAddVariant(productId ?? 0);
  const generate = useGenerateVariants(productId ?? 0);

  async function toggleArchived(variant: ProductVariant) {
    setBusyId(variant.id);
    try {
      await archive.mutateAsync({ id: variant.id, archived: !variant.isArchived });
      toast.success(variant.isArchived ? 'Variant restored' : 'Variant archived');
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : 'Could not update the variant');
    } finally {
      setBusyId(null);
    }
  }

  return (
    <Drawer
      open={productId !== null}
      onClose={onClose}
      title={product?.name ?? 'Variants'}
      subtitle={product ? `${product.skuPrefix} · ${product.variants.length} variants` : undefined}
    >
      {isLoading && <p className="text-sm text-muted-foreground">Loading…</p>}

      {product && product.variants.length === 0 && (
        <EmptyState title="No variants" hint="Every product should have at least one." />
      )}

      {product && (
        <AddVariantPanel
          mode={adding}
          onMode={setAdding}
          busy={addVariant.isPending || generate.isPending}
          onAddOne={async (attributes, sku, barcode) => {
            await addVariant.mutateAsync({
              attributes,
              sku: sku || undefined,
              barcode: barcode || null,
            });
            setAdding(null);
          }}
          onGenerate={async (axes) => {
            const result = await generate.mutateAsync({ axes, dryRun: false });
            toast.success(
              `${result.created.length} variant${result.created.length === 1 ? '' : 's'} created` +
                (result.skipped.length > 0 ? `, ${result.skipped.length} already existed` : ''),
            );
            setAdding(null);
          }}
        />
      )}

      <ul className="space-y-2">
        {product?.variants.map((variant) => (
          <li
            key={variant.id}
            className={`rounded-[var(--radius)] border border-border p-4 ${
              variant.isArchived ? 'opacity-60' : ''
            }`}
          >
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0 space-y-1.5">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-mono text-sm font-medium">{variant.sku}</span>
                  {variant.isArchived && <Badge tone="warning">Archived</Badge>}
                </div>

                {variant.attributes && Object.keys(variant.attributes).length > 0 ? (
                  <div className="flex flex-wrap gap-1.5">
                    {Object.entries(variant.attributes).map(([key, value]) => (
                      <Badge key={key} tone="muted">
                        {key}: {value}
                      </Badge>
                    ))}
                  </div>
                ) : (
                  <p className="text-xs text-muted-foreground">No variations</p>
                )}

                <dl className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
                  {variant.barcode && (
                    <div className="flex gap-1">
                      <dt>Barcode</dt>
                      <dd className="font-mono text-foreground">{variant.barcode}</dd>
                    </div>
                  )}
                  {variant.gtin && (
                    <div className="flex gap-1">
                      <dt>GTIN</dt>
                      <dd className="font-mono text-foreground">{variant.gtin}</dd>
                    </div>
                  )}
                  {variant.weightGrams !== null && (
                    <div className="flex gap-1">
                      <dt>Weight</dt>
                      <dd className="text-foreground">{variant.weightGrams} g</dd>
                    </div>
                  )}
                </dl>
              </div>

              <div className="flex shrink-0 gap-1">
                <Button
                  variant="ghost"
                  onClick={() =>
                    setCostsFor((current) => (current === variant.id ? null : variant.id))
                  }
                >
                  {costsFor === variant.id ? 'Hide costs' : 'Costs'}
                </Button>
                <Button
                  variant={variant.isArchived ? 'secondary' : 'ghost'}
                  disabled={busyId === variant.id}
                  onClick={() => void toggleArchived(variant)}
                >
                  {variant.isArchived ? 'Restore' : 'Archive'}
                </Button>
              </div>
            </div>

            {costsFor === variant.id && (
              <div className="mt-4 space-y-6 border-t border-border pt-4">
                <CostBreakdown variantId={variant.id} />
                <ChannelMatrix variantId={variant.id} />
              </div>
            )}
          </li>
        ))}
      </ul>
    </Drawer>
  );
}

/**
 * Adding variants to an existing product, two ways:
 *  - one at a time, with an optional hand-written SKU and barcode
 *  - by axes, which generates the cartesian product and skips combinations
 *    that already exist rather than failing the whole request
 */
function AddVariantPanel({
  mode,
  onMode,
  busy,
  onAddOne,
  onGenerate,
}: {
  mode: 'single' | 'generate' | null;
  onMode: (mode: 'single' | 'generate' | null) => void;
  busy: boolean;
  onAddOne: (
    attributes: Record<string, string>,
    sku: string,
    barcode: string,
  ) => Promise<void>;
  onGenerate: (axes: { name: string; values: string[] }[]) => Promise<void>;
}) {
  const [attrText, setAttrText] = useState('');
  const [sku, setSku] = useState('');
  const [barcode, setBarcode] = useState('');
  const [axes, setAxes] = useState([{ name: '', values: '' }]);
  const [error, setError] = useState<string | null>(null);

  /** "Colour: Red, Size: L" -> { Colour: 'Red', Size: 'L' } */
  function parseAttributes(text: string): Record<string, string> {
    const result: Record<string, string> = {};
    for (const pair of text.split(',')) {
      const [key, ...rest] = pair.split(':');
      const value = rest.join(':').trim();
      if (key?.trim() && value) result[key.trim()] = value;
    }
    return result;
  }

  async function guard(action: () => Promise<void>) {
    setError(null);
    try {
      await action();
      setAttrText('');
      setSku('');
      setBarcode('');
      setAxes([{ name: '', values: '' }]);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'That did not work');
    }
  }

  if (mode === null) {
    return (
      <div className="mb-4 flex gap-2">
        <Button onClick={() => onMode('single')}>Add a variant</Button>
        <Button onClick={() => onMode('generate')}>Generate variants</Button>
      </div>
    );
  }

  return (
    <section className="mb-4 space-y-3 rounded-[var(--radius)] border border-border p-4">
      {mode === 'single' ? (
        <>
          <h3 className="text-sm font-medium">Add one variant</h3>
          <label className="block space-y-1 text-sm">
            <span className="text-xs text-muted-foreground">
              Attributes, as `Name: Value` pairs
            </span>
            <Input
              value={attrText}
              onChange={(event) => setAttrText(event.target.value)}
              placeholder="Colour: Red, Size: L"
            />
          </label>
          <div className="flex gap-2">
            <label className="block flex-1 space-y-1 text-sm">
              <span className="text-xs text-muted-foreground">SKU (blank = generated)</span>
              <Input
                value={sku}
                onChange={(event) => setSku(event.target.value.toUpperCase())}
                placeholder="SOCKS-RED-L"
              />
            </label>
            <label className="block flex-1 space-y-1 text-sm">
              <span className="text-xs text-muted-foreground">Barcode (optional)</span>
              <Input
                value={barcode}
                onChange={(event) => setBarcode(event.target.value)}
                placeholder="5012345678900"
              />
            </label>
          </div>
          <div className="flex gap-2">
            <Button
              variant="primary"
              disabled={busy}
              onClick={() => void guard(() => onAddOne(parseAttributes(attrText), sku, barcode))}
            >
              {busy ? 'Adding…' : 'Add variant'}
            </Button>
            <Button onClick={() => onMode(null)}>Cancel</Button>
          </div>
        </>
      ) : (
        <>
          <h3 className="text-sm font-medium">Generate variants</h3>
          <p className="text-xs text-muted-foreground">
            Every combination is created. Ones that already exist are skipped, so this is safe
            to re-run after adding a value.
          </p>
          {axes.map((axis, index) => (
            <div key={index} className="flex gap-2">
              <Input
                value={axis.name}
                onChange={(event) =>
                  setAxes((c) =>
                    c.map((a, i) => (i === index ? { ...a, name: event.target.value } : a)),
                  )
                }
                placeholder="Colour"
                className="w-36"
              />
              <Input
                value={axis.values}
                onChange={(event) =>
                  setAxes((c) =>
                    c.map((a, i) => (i === index ? { ...a, values: event.target.value } : a)),
                  )
                }
                placeholder="Red, Blue"
              />
            </div>
          ))}
          <div className="flex gap-2">
            {axes.length < 4 && (
              <Button onClick={() => setAxes((c) => [...c, { name: '', values: '' }])}>
                Add an axis
              </Button>
            )}
            <Button
              variant="primary"
              disabled={busy}
              onClick={() => {
                const parsed = axes
                  .map((a) => ({
                    name: a.name.trim(),
                    values: a.values.split(',').map((v) => v.trim()).filter(Boolean),
                  }))
                  .filter((a) => a.name !== '' && a.values.length > 0);

                if (parsed.length === 0) {
                  setError('Give at least one axis a name and some values');
                  return;
                }
                void guard(() => onGenerate(parsed));
              }}
            >
              {busy ? 'Generating…' : 'Generate'}
            </Button>
            <Button onClick={() => onMode(null)}>Cancel</Button>
          </div>
        </>
      )}

      {error && <p className="text-sm text-destructive">{error}</p>}
    </section>
  );
}

import { useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import type { ProductDetail } from '@inventory/shared';
import { ApiError } from '@/lib/api-client';
import { Badge, Button, Drawer, Input, Select } from '@/components/ui/primitives';
import { flattenCategories, useCategories, useCreateProduct, useProduct, useUpdateProduct } from './api';

/** One axis of the cartesian generator: a name and its values. */
interface Axis {
  name: string;
  values: string;
}

/**
 * Create or edit a product.
 *
 * Two ways to define variants, because both are real workflows:
 *  - **axes** — "Colour: Red, Blue / Size: S, M, L" builds the 6 combinations
 *  - **none** — a product with no variations still gets one default variant,
 *    because everything downstream references variants, never products
 *
 * Editing deliberately does NOT touch variants: they carry stock, listings and
 * order history, so they are managed one at a time in the variant drawer.
 */
export function ProductForm({
  open,
  productId,
  onClose,
}: {
  open: boolean;
  /** Null to create; an id to edit. */
  productId: number | null;
  onClose: () => void;
}) {
  const isEdit = productId !== null;
  const { data: existing } = useProduct(isEdit ? productId : null);
  const { data: categories } = useCategories();
  const create = useCreateProduct();
  const update = useUpdateProduct();

  const [name, setName] = useState('');
  const [skuPrefix, setSkuPrefix] = useState('');
  const [categoryId, setCategoryId] = useState<number | ''>('');
  const [brand, setBrand] = useState('');
  const [description, setDescription] = useState('');
  const [axes, setAxes] = useState<Axis[]>([{ name: '', values: '' }]);
  const [error, setError] = useState<string | null>(null);

  const categoryOptions = useMemo(() => flattenCategories(categories ?? []), [categories]);

  // Load the product being edited, and reset cleanly between openings.
  useEffect(() => {
    if (!open) return;
    setError(null);

    if (isEdit && existing) {
      setName(existing.name);
      setSkuPrefix(existing.skuPrefix);
      setCategoryId(existing.categoryId ?? '');
      setBrand(existing.brand ?? '');
      setDescription(existing.description ?? '');
    } else if (!isEdit) {
      setName('');
      setSkuPrefix('');
      setCategoryId('');
      setBrand('');
      setDescription('');
      setAxes([{ name: '', values: '' }]);
    }
  }, [open, isEdit, existing]);

  /** Cartesian product of the filled-in axes, previewed before saving. */
  const combinations = useMemo(() => {
    const filled = axes
      .map((axis) => ({
        name: axis.name.trim(),
        values: axis.values
          .split(',')
          .map((v) => v.trim())
          .filter(Boolean),
      }))
      .filter((axis) => axis.name !== '' && axis.values.length > 0);

    if (filled.length === 0) return [];

    return filled.reduce<Record<string, string>[]>(
      (acc, axis) => acc.flatMap((combo) => axis.values.map((v) => ({ ...combo, [axis.name]: v }))),
      [{}],
    );
  }, [axes]);

  async function submit() {
    setError(null);

    if (name.trim() === '') {
      setError('A product needs a name');
      return;
    }

    try {
      if (isEdit) {
        await update.mutateAsync({
          id: productId,
          body: {
            name: name.trim(),
            skuPrefix: skuPrefix.trim() || undefined,
            categoryId: categoryId === '' ? null : categoryId,
            brand: brand.trim() || null,
            description: description.trim() || null,
          },
        });
        toast.success('Product updated');
      } else {
        const created = await create.mutateAsync({
          name: name.trim(),
          // Omit and the server derives one from the name, uniquely.
          skuPrefix: skuPrefix.trim() || undefined,
          categoryId: categoryId === '' ? null : categoryId,
          brand: brand.trim() || null,
          description: description.trim() || null,
          // No axes filled in means no variants supplied, and the server
          // creates the single default variant every product must have.
          variants: combinations.map((attributes) => ({ attributes })),
        });
        toast.success(
          `${created.name} created with ${created.variants.length} variant${
            created.variants.length === 1 ? '' : 's'
          }`,
        );
      }
      onClose();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not save the product');
    }
  }

  const busy = create.isPending || update.isPending;

  return (
    <Drawer
      open={open}
      onClose={onClose}
      title={isEdit ? `Edit ${existing?.name ?? 'product'}` : 'New product'}
      subtitle={
        isEdit
          ? 'Variants are managed individually from the variants list.'
          : 'Every product gets at least one variant, even with no variations.'
      }
    >
      <div className="space-y-5">
        <label className="block space-y-1 text-sm">
          <span className="font-medium">Name</span>
          <Input
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder="Merino Wool Socks"
            autoFocus
          />
        </label>

        <div className="grid gap-4 sm:grid-cols-2">
          <label className="block space-y-1 text-sm">
            <span className="font-medium">SKU prefix</span>
            <Input
              value={skuPrefix}
              onChange={(event) => setSkuPrefix(event.target.value.toUpperCase())}
              placeholder="derived from the name"
            />
            <span className="block text-xs text-muted-foreground">
              Variant SKUs build on this, e.g. SOCKS-RED-L.
            </span>
          </label>

          <label className="block space-y-1 text-sm">
            <span className="font-medium">Category</span>
            <Select
              value={categoryId}
              onChange={(event) =>
                setCategoryId(event.target.value ? Number(event.target.value) : '')
              }
              className="w-full"
            >
              <option value="">No category</option>
              {categoryOptions.map((option) => (
                <option key={option.id} value={option.id}>
                  {option.label}
                </option>
              ))}
            </Select>
          </label>
        </div>

        <label className="block space-y-1 text-sm">
          <span className="font-medium">Brand</span>
          <Input
            value={brand}
            onChange={(event) => setBrand(event.target.value)}
            placeholder="optional"
          />
        </label>

        <label className="block space-y-1 text-sm">
          <span className="font-medium">Description</span>
          <textarea
            value={description}
            onChange={(event) => setDescription(event.target.value)}
            rows={3}
            placeholder="optional"
            className="w-full rounded-md border border-border bg-background px-3 py-2 text-sm outline-none focus:border-primary"
          />
        </label>

        {!isEdit && (
          <section className="space-y-3 rounded-[var(--radius)] border border-border p-4">
            <div>
              <h3 className="text-sm font-medium">Variations</h3>
              <p className="text-xs text-muted-foreground">
                Give each variation a name and comma-separated values. Leave blank for a
                product with no variations — it still gets one default variant.
              </p>
            </div>

            {axes.map((axis, index) => (
              <div key={index} className="flex gap-2">
                <Input
                  value={axis.name}
                  onChange={(event) =>
                    setAxes((current) =>
                      current.map((a, i) => (i === index ? { ...a, name: event.target.value } : a)),
                    )
                  }
                  placeholder="Colour"
                  className="w-40"
                />
                <Input
                  value={axis.values}
                  onChange={(event) =>
                    setAxes((current) =>
                      current.map((a, i) =>
                        i === index ? { ...a, values: event.target.value } : a,
                      ),
                    )
                  }
                  placeholder="Red, Blue, Green"
                />
                {axes.length > 1 && (
                  <Button
                    variant="ghost"
                    onClick={() => setAxes((current) => current.filter((_, i) => i !== index))}
                    aria-label="Remove this variation"
                  >
                    Remove
                  </Button>
                )}
              </div>
            ))}

            {axes.length < 4 && (
              <Button onClick={() => setAxes((current) => [...current, { name: '', values: '' }])}>
                Add a variation
              </Button>
            )}

            <div className="text-sm">
              {combinations.length === 0 ? (
                <span className="text-muted-foreground">
                  One default variant will be created.
                </span>
              ) : (
                <>
                  <span className="font-medium">
                    {combinations.length} variant{combinations.length === 1 ? '' : 's'} will be
                    created:
                  </span>
                  <div className="mt-1.5 flex max-h-32 flex-wrap gap-1 overflow-y-auto">
                    {combinations.slice(0, 24).map((combo, i) => (
                      <Badge key={i} tone="muted">
                        {Object.values(combo).join(' / ')}
                      </Badge>
                    ))}
                    {combinations.length > 24 && (
                      <span className="text-xs text-muted-foreground">
                        and {combinations.length - 24} more
                      </span>
                    )}
                  </div>
                </>
              )}
            </div>
          </section>
        )}

        {error && <p className="text-sm text-destructive">{error}</p>}

        <div className="flex gap-2">
          <Button variant="primary" disabled={busy} onClick={() => void submit()}>
            {busy ? 'Saving…' : isEdit ? 'Save changes' : 'Create product'}
          </Button>
          <Button onClick={onClose}>Cancel</Button>
        </div>
      </div>
    </Drawer>
  );
}

import { useMemo, useState } from 'react';
import { useFieldArray, useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { toast } from 'sonner';
import {
  ALLOCATION_HINTS,
  ALLOCATION_LABELS,
  createVariantCostBody,
  moneyString,
  type CostComponentType,
  type CreateVariantCostBody,
  type PreviewLandedCostBody,
  type VariantCost,
} from '@inventory/shared';
import { ApiError } from '@/lib/api-client';
import { useDebounced } from '@/lib/use-debounced';
import { Badge, Button, Input, Select } from '@/components/ui/primitives';
import { LandedCostTable } from './landed-cost-table';
import {
  useComponentTypes,
  useCreateVariantCost,
  useLandedCostPreview,
  useSuppliers,
  useUpdateVariantCost,
} from './api';

/**
 * The cost build-up editor: supplier price plus an unlimited number of cost
 * components, effective-dated.
 *
 * Two things it deliberately does NOT do:
 *
 *  - It never calculates. Every figure on screen comes from
 *    POST /api/costing/landed-cost/preview, which runs the same
 *    `calculateLandedCost` the saved breakdown uses. A second implementation in
 *    the browser would drift, and money arithmetic in JS numbers is banned.
 *  - It never touches average cost. What is saved here is a PLANNING number;
 *    `stock_items.avg_unit_cost` only ever moves on a receipt.
 *
 * Component types are read from the database, so a component invented on the
 * Costing tab five seconds ago is selectable here with no code change.
 */

/** Local date, not UTC — a build-up starting "today" means the user's today. */
function todayIso(): string {
  const now = new Date();
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

function isMoney(value: unknown): value is string {
  return moneyString.safeParse(value).success;
}

/** Blank inputs mean "not set", which the API spells as null. */
function blankToNull(value: string): string | null {
  return value.trim() === '' ? null : value;
}

interface ConflictRange {
  id: number;
  effectiveFrom: string;
  effectiveTo: string | null;
}

export function CostBuildUpEditor({
  variantId,
  existing,
  onClose,
}: {
  variantId: number;
  /** null creates a new build-up; otherwise this one is edited in place. */
  existing: VariantCost | null;
  onClose: () => void;
}) {
  const { data: suppliers } = useSuppliers();
  // Inactive types are fetched too: an existing build-up may reference one, and
  // it still needs a readable label even though it cannot be chosen again.
  const { data: allTypes } = useComponentTypes(true);
  const create = useCreateVariantCost();
  const update = useUpdateVariantCost();
  const [conflicts, setConflicts] = useState<ConflictRange[] | null>(null);

  const typeById = useMemo(() => {
    const map = new Map<number, CostComponentType>();
    for (const type of allTypes ?? []) map.set(type.id, type);
    return map;
  }, [allTypes]);

  const form = useForm<CreateVariantCostBody>({
    resolver: zodResolver(createVariantCostBody),
    defaultValues: existing
      ? {
          variantId,
          supplierId: existing.supplierId,
          supplierUnitPrice: existing.supplierUnitPrice,
          currency: existing.currency,
          defaultOrderQty: existing.defaultOrderQty,
          effectiveFrom: existing.effectiveFrom,
          effectiveTo: existing.effectiveTo,
          notes: existing.notes,
          lines: existing.lines.map((line) => ({
            componentTypeId: line.componentTypeId,
            value: line.value,
            notes: line.notes,
          })),
        }
      : {
          variantId,
          supplierId: null,
          supplierUnitPrice: '',
          currency: 'GBP',
          defaultOrderQty: 1,
          effectiveFrom: todayIso(),
          effectiveTo: null,
          notes: null,
          lines: [],
        },
  });

  const lines = useFieldArray({ control: form.control, name: 'lines' });
  const values = form.watch();

  /* ------------------------------------------------------------ live preview */

  const draft = useMemo<PreviewLandedCostBody | null>(() => {
    if (!isMoney(values.supplierUnitPrice)) return null;

    const quantity = Number(values.defaultOrderQty);
    if (!Number.isInteger(quantity) || quantity < 1) return null;

    // Half-typed rows are skipped rather than blocking the whole preview, so the
    // numbers keep updating while a new component is being filled in.
    const seen = new Set<number>();
    const ready: PreviewLandedCostBody['lines'] = [];

    for (const line of values.lines ?? []) {
      const componentTypeId = Number(line?.componentTypeId);
      if (!Number.isInteger(componentTypeId) || componentTypeId < 1) continue;
      if (!isMoney(line?.value)) continue;
      if (seen.has(componentTypeId)) continue;
      seen.add(componentTypeId);
      ready.push({ componentTypeId, value: line.value });
    }

    return { supplierUnitPrice: values.supplierUnitPrice, quantity, lines: ready };
  }, [values.supplierUnitPrice, values.defaultOrderQty, values.lines]);

  // Debounce a string, not the object: a stable primitive keeps the timer from
  // resetting every render and keeps the query key identical between renders.
  const draftKey = draft === null ? '' : JSON.stringify(draft);
  const debouncedKey = useDebounced(draftKey, 300);
  const previewBody = useMemo(
    () => (debouncedKey === '' ? null : (JSON.parse(debouncedKey) as PreviewLandedCostBody)),
    [debouncedKey],
  );
  const { data: preview, isFetching: previewing } = useLandedCostPreview(previewBody);

  /* --------------------------------------------------------------- components */

  const chosen = new Set(
    (values.lines ?? []).map((line) => Number(line?.componentTypeId)).filter(Boolean),
  );

  /** Active types, minus the ones another row already uses, plus this row's own. */
  function optionsFor(currentId: number): CostComponentType[] {
    return (allTypes ?? []).filter(
      (type) => type.id === currentId || (type.isActive && !chosen.has(type.id)),
    );
  }

  const spare = (allTypes ?? []).filter((type) => type.isActive && !chosen.has(type.id));

  /* --------------------------------------------------------------------- save */

  const onSubmit = form.handleSubmit(async (submitted) => {
    setConflicts(null);

    const inactive = (submitted.lines ?? []).find(
      (line) => typeById.get(line.componentTypeId)?.isActive === false,
    );
    if (inactive) {
      const type = typeById.get(inactive.componentTypeId);
      toast.error(`${type?.name ?? 'That component'} is inactive — replace or remove that line`);
      return;
    }

    try {
      if (existing) {
        // supplierId is absent from the update schema on purpose: repointing a
        // saved build-up at a different supplier would rewrite history. Price
        // another supplier by adding a build-up of its own.
        await update.mutateAsync({
          id: existing.id,
          body: {
            supplierUnitPrice: submitted.supplierUnitPrice,
            currency: submitted.currency,
            defaultOrderQty: submitted.defaultOrderQty,
            effectiveFrom: submitted.effectiveFrom,
            effectiveTo: submitted.effectiveTo ?? null,
            notes: submitted.notes ?? null,
            lines: submitted.lines,
          },
        });
        toast.success('Cost build-up updated');
      } else {
        await create.mutateAsync(submitted);
        toast.success('Cost build-up saved — landed cost is live');
      }
      onClose();
    } catch (err) {
      if (err instanceof ApiError && err.code === 'CONFLICT') {
        const details = err.details as { conflictsWith?: ConflictRange[] } | undefined;
        setConflicts(details?.conflictsWith ?? []);
      }
      toast.error(err instanceof ApiError ? err.message : 'Could not save the build-up');
    }
  });

  const busy = create.isPending || update.isPending;
  const currency = values.currency || 'GBP';

  return (
    <form
      onSubmit={onSubmit}
      className="space-y-5 rounded-[var(--radius)] border border-primary/40 p-4"
    >
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="text-sm font-semibold">
            {existing ? 'Edit cost build-up' : 'New cost build-up'}
          </h3>
          <p className="text-xs text-muted-foreground">
            What one unit is expected to cost to acquire. Saving this does not touch the moving
            average — that only moves when stock is received.
          </p>
        </div>
        <Badge tone="muted">Planning</Badge>
      </header>

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <label className="space-y-1 text-sm">
          <span className="font-medium">Supplier</span>
          <Select
            className="w-full"
            disabled={existing !== null}
            value={values.supplierId ?? ''}
            onChange={(event) =>
              form.setValue(
                'supplierId',
                event.target.value === '' ? null : Number(event.target.value),
                { shouldDirty: true },
              )
            }
          >
            <option value="">Any supplier (fallback)</option>
            {suppliers
              ?.filter((supplier) => !supplier.isArchived || supplier.id === values.supplierId)
              .map((supplier) => (
                <option key={supplier.id} value={supplier.id}>
                  {supplier.code} · {supplier.name}
                </option>
              ))}
          </Select>
          <span className="block text-xs text-muted-foreground">
            {existing
              ? 'Fixed once saved — add a separate build-up for another supplier.'
              : 'A supplier-specific build-up wins over the fallback on the same date.'}
          </span>
        </label>

        <label className="space-y-1 text-sm">
          <span className="font-medium">Supplier unit price</span>
          <Input
            inputMode="decimal"
            placeholder="12.4000"
            {...form.register('supplierUnitPrice')}
          />
          {form.formState.errors.supplierUnitPrice && (
            <span className="block text-xs text-destructive">
              {form.formState.errors.supplierUnitPrice.message}
            </span>
          )}
        </label>

        <label className="space-y-1 text-sm">
          <span className="font-medium">Currency</span>
          <Input
            maxLength={3}
            className="uppercase"
            {...form.register('currency', {
              setValueAs: (value: string) => value.trim().toUpperCase(),
            })}
          />
        </label>

        <label className="space-y-1 text-sm">
          <span className="font-medium">Quoted quantity</span>
          <Input
            type="number"
            min={1}
            {...form.register('defaultOrderQty', { valueAsNumber: true })}
          />
          <span className="block text-xs text-muted-foreground">
            Per-order components are divided by this.
          </span>
          {form.formState.errors.defaultOrderQty && (
            <span className="block text-xs text-destructive">
              {form.formState.errors.defaultOrderQty.message}
            </span>
          )}
        </label>

        <label className="space-y-1 text-sm">
          <span className="font-medium">Effective from</span>
          <Input type="date" {...form.register('effectiveFrom')} />
          {form.formState.errors.effectiveFrom && (
            <span className="block text-xs text-destructive">
              {form.formState.errors.effectiveFrom.message}
            </span>
          )}
        </label>

        <label className="space-y-1 text-sm">
          <span className="font-medium">Effective to</span>
          <Input type="date" {...form.register('effectiveTo', { setValueAs: blankToNull })} />
          <span className="block text-xs text-muted-foreground">Blank means still current.</span>
          {form.formState.errors.effectiveTo && (
            <span className="block text-xs text-destructive">
              {form.formState.errors.effectiveTo.message}
            </span>
          )}
        </label>
      </div>

      <section className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h4 className="text-sm font-medium">Cost components</h4>
            <p className="text-xs text-muted-foreground">
              Delivery, customs, packaging, handling — anything defined on the Costing tab. Add
              as many as the cost has.
            </p>
          </div>
          <Button
            type="button"
            disabled={spare.length === 0}
            onClick={() =>
              lines.append({ componentTypeId: spare[0]?.id ?? 0, value: '', notes: null })
            }
          >
            Add a component
          </Button>
        </div>

        {lines.fields.length === 0 && (
          <p className="rounded-[var(--radius)] border border-dashed border-border px-3 py-4 text-xs text-muted-foreground">
            No components yet — the landed cost is just the supplier price.
          </p>
        )}

        <ul className="space-y-2">
          {lines.fields.map((field, index) => {
            const selectedId = Number(values.lines?.[index]?.componentTypeId ?? 0);
            const type = typeById.get(selectedId);

            return (
              <li
                key={field.id}
                className="grid items-start gap-2 rounded-[var(--radius)] border border-border p-3 sm:grid-cols-[minmax(0,1fr)_11rem_auto]"
              >
                <div className="space-y-1">
                  <Select
                    className="w-full"
                    value={selectedId === 0 ? '' : selectedId}
                    onChange={(event) =>
                      form.setValue(
                        `lines.${index}.componentTypeId`,
                        Number(event.target.value),
                        { shouldDirty: true, shouldValidate: true },
                      )
                    }
                  >
                    <option value="" disabled>
                      Choose a component…
                    </option>
                    {optionsFor(selectedId).map((option) => (
                      <option key={option.id} value={option.id}>
                        {option.name}
                        {option.isActive ? '' : ' (inactive)'}
                      </option>
                    ))}
                  </Select>
                  <span className="block text-xs text-muted-foreground">
                    {type
                      ? ALLOCATION_HINTS[type.allocation]
                      : 'Pick a component to see how it is allocated.'}
                  </span>
                </div>

                <label className="space-y-1">
                  <span className="sr-only">Value</span>
                  <div className="flex items-center gap-1.5">
                    <Input
                      inputMode="decimal"
                      placeholder={type?.allocation === 'percent_of_supplier' ? '4' : '0.4000'}
                      {...form.register(`lines.${index}.value`)}
                    />
                    <span className="shrink-0 text-xs text-muted-foreground">
                      {type?.allocation === 'percent_of_supplier' ? '%' : currency}
                    </span>
                  </div>
                  <span className="block text-xs text-muted-foreground">
                    {type ? ALLOCATION_LABELS[type.allocation] : '—'}
                  </span>
                  {form.formState.errors.lines?.[index]?.value && (
                    <span className="block text-xs text-destructive">
                      {form.formState.errors.lines[index]?.value?.message}
                    </span>
                  )}
                </label>

                <Button type="button" variant="ghost" onClick={() => lines.remove(index)}>
                  Remove
                </Button>
              </li>
            );
          })}
        </ul>
      </section>

      <section className="space-y-2 rounded-[var(--radius)] bg-muted/40 p-3">
        <div className="flex items-center justify-between gap-2">
          <h4 className="text-sm font-medium">
            Landed cost preview{' '}
            <span className="text-xs font-normal text-muted-foreground">
              (calculated by the API, nothing saved)
            </span>
          </h4>
          {previewing && <span className="text-xs text-muted-foreground">Recalculating…</span>}
        </div>

        {preview ? (
          <LandedCostTable breakdown={preview} />
        ) : (
          <p className="py-3 text-xs text-muted-foreground">
            Enter a supplier unit price to see the landed cost.
          </p>
        )}
      </section>

      {conflicts && (
        <div className="space-y-1 rounded-[var(--radius)] border border-destructive/40 p-3 text-sm">
          <p className="font-medium text-destructive">
            That date range overlaps an existing build-up
          </p>
          <p className="text-xs text-muted-foreground">
            One variant and supplier can only have one build-up in force on any given day. Close
            the existing one first, or start this one after it ends.
          </p>
          <ul className="text-xs text-muted-foreground">
            {conflicts.map((conflict) => (
              <li key={conflict.id}>
                #{conflict.id}: {conflict.effectiveFrom} to {conflict.effectiveTo ?? 'current'}
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="flex gap-2">
        <Button type="submit" variant="primary" disabled={busy}>
          {busy ? 'Saving…' : existing ? 'Save changes' : 'Save build-up'}
        </Button>
        <Button type="button" onClick={onClose} disabled={busy}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { toast } from 'sonner';
import {
  ALLOCATION_HINTS,
  ALLOCATION_LABELS,
  COST_ALLOCATIONS,
  createCostComponentTypeBody,
  type CreateCostComponentTypeBody,
} from '@inventory/shared';
import { ApiError } from '@/lib/api-client';
import { Badge, Button, EmptyState, Input, Select } from '@/components/ui/primitives';
import { useComponentTypes, useCreateComponentType, useSuppliers } from '@/features/costing/api';

/**
 * Cost component types are the extension point: adding one here makes it
 * available to every cost build-up and it appears in landed cost immediately.
 * No deploy, no code change — the calculator dispatches on `allocation` alone.
 */
export function CostingPage() {
  return (
    <div className="space-y-8 p-8">
      <header>
        <h1 className="text-2xl font-semibold">Costing</h1>
        <p className="text-sm text-muted-foreground">
          Cost components and suppliers. Landed cost per variant lives on the product's variant
          drawer.
        </p>
      </header>

      <ComponentTypes />
      <Suppliers />
    </div>
  );
}

function ComponentTypes() {
  const { data: types, isLoading } = useComponentTypes(true);
  const create = useCreateComponentType();
  const [open, setOpen] = useState(false);

  const form = useForm<CreateCostComponentTypeBody>({
    resolver: zodResolver(createCostComponentTypeBody),
    defaultValues: { code: '', name: '', allocation: 'per_unit', sortOrder: 0 },
  });

  const onSubmit = form.handleSubmit(async (values) => {
    try {
      await create.mutateAsync(values);
      toast.success(`${values.code} added — it is live in landed cost immediately`);
      form.reset();
      setOpen(false);
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : 'Could not create the component type');
    }
  });

  return (
    <section className="space-y-3">
      <div className="flex items-end justify-between gap-3">
        <div>
          <h2 className="text-lg font-medium">Cost components</h2>
          <p className="text-sm text-muted-foreground">
            Each one is a row, not code. Add a component and it shows up in every landed-cost
            breakdown that uses it.
          </p>
        </div>
        <Button variant="primary" onClick={() => setOpen((o) => !o)}>
          {open ? 'Cancel' : 'New component'}
        </Button>
      </div>

      {open && (
        <form
          onSubmit={onSubmit}
          className="grid gap-3 rounded-[var(--radius)] border border-border p-4 sm:grid-cols-2"
        >
          <label className="space-y-1 text-sm">
            <span className="font-medium">Code</span>
            <Input {...form.register('code')} placeholder="FREIGHT" />
            {form.formState.errors.code && (
              <span className="block text-xs text-destructive">
                {form.formState.errors.code.message}
              </span>
            )}
          </label>

          <label className="space-y-1 text-sm">
            <span className="font-medium">Name</span>
            <Input {...form.register('name')} placeholder="Inbound freight" />
          </label>

          <label className="space-y-1 text-sm">
            <span className="font-medium">Allocation</span>
            <Select {...form.register('allocation')} className="w-full">
              {COST_ALLOCATIONS.map((allocation) => (
                <option key={allocation} value={allocation}>
                  {ALLOCATION_LABELS[allocation]}
                </option>
              ))}
            </Select>
            <span className="block text-xs text-muted-foreground">
              {ALLOCATION_HINTS[form.watch('allocation')]}
            </span>
          </label>

          <label className="space-y-1 text-sm">
            <span className="font-medium">Sort order</span>
            <Input type="number" {...form.register('sortOrder', { valueAsNumber: true })} />
          </label>

          <div className="sm:col-span-2">
            <Button type="submit" variant="primary" disabled={create.isPending}>
              {create.isPending ? 'Adding…' : 'Add component'}
            </Button>
          </div>
        </form>
      )}

      <div className="overflow-x-auto rounded-[var(--radius)] border border-border">
        <table className="w-full border-collapse text-left text-sm">
          <thead className="border-b border-border bg-muted/40 text-xs text-muted-foreground">
            <tr>
              <th className="px-4 py-2 font-medium">Code</th>
              <th className="px-4 py-2 font-medium">Name</th>
              <th className="px-4 py-2 font-medium">Allocation</th>
              <th className="px-4 py-2 text-right font-medium">Order</th>
              <th className="px-4 py-2 font-medium">Status</th>
            </tr>
          </thead>
          <tbody>
            {types?.map((type) => (
              <tr key={type.id} className="border-b border-border last:border-0">
                <td className="px-4 py-2 font-mono text-xs">{type.code}</td>
                <td className="px-4 py-2">{type.name}</td>
                <td className="px-4 py-2 text-muted-foreground">
                  {ALLOCATION_LABELS[type.allocation]}
                </td>
                <td className="px-4 py-2 text-right tabular-nums">{type.sortOrder}</td>
                <td className="px-4 py-2">
                  {type.isActive ? (
                    <Badge tone="muted">Active</Badge>
                  ) : (
                    <Badge tone="warning">Inactive</Badge>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>

        {isLoading && (
          <p className="px-4 py-8 text-center text-sm text-muted-foreground">Loading…</p>
        )}
        {!isLoading && types?.length === 0 && (
          <EmptyState
            title="No cost components yet"
            hint="Add freight, duty or packaging to start building landed costs."
          />
        )}
      </div>
    </section>
  );
}

function Suppliers() {
  const { data: suppliers, isLoading } = useSuppliers();

  return (
    <section className="space-y-3">
      <div>
        <h2 className="text-lg font-medium">Suppliers</h2>
        <p className="text-sm text-muted-foreground">
          Cost build-ups are effective-dated per supplier. Purchase orders arrive in phase 4.
        </p>
      </div>

      <div className="overflow-x-auto rounded-[var(--radius)] border border-border">
        <table className="w-full border-collapse text-left text-sm">
          <thead className="border-b border-border bg-muted/40 text-xs text-muted-foreground">
            <tr>
              <th className="px-4 py-2 font-medium">Code</th>
              <th className="px-4 py-2 font-medium">Name</th>
              <th className="px-4 py-2 font-medium">Currency</th>
              <th className="px-4 py-2 text-right font-medium">Lead time</th>
            </tr>
          </thead>
          <tbody>
            {suppliers?.map((supplier) => (
              <tr key={supplier.id} className="border-b border-border last:border-0">
                <td className="px-4 py-2 font-mono text-xs">{supplier.code}</td>
                <td className="px-4 py-2">{supplier.name}</td>
                <td className="px-4 py-2 text-muted-foreground">{supplier.currency}</td>
                <td className="px-4 py-2 text-right tabular-nums">
                  {supplier.leadTimeDays === null ? '—' : `${supplier.leadTimeDays} days`}
                </td>
              </tr>
            ))}
          </tbody>
        </table>

        {isLoading && (
          <p className="px-4 py-8 text-center text-sm text-muted-foreground">Loading…</p>
        )}
        {!isLoading && suppliers?.length === 0 && (
          <EmptyState title="No suppliers yet" hint="Add one to price variants against it." />
        )}
      </div>
    </section>
  );
}

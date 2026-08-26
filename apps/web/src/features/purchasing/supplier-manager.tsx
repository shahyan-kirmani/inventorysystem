import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import type { Supplier } from '@inventory/shared';
import { ApiError } from '@/lib/api-client';
import { Badge, Button, Drawer, EmptyState, Input } from '@/components/ui/primitives';
import {
  useArchiveSupplier,
  useCreateSupplier,
  useSuppliers,
  useUpdateSupplier,
} from '@/features/costing/api';

/**
 * Suppliers, in one panel: the list, plus an inline editor.
 *
 * Lead time is the field that matters beyond bookkeeping — reorder
 * recommendations multiply it by the sales rate to work out how much to buy, so
 * a blank lead time quietly makes those numbers wrong.
 */
export function SupplierManager({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { data: suppliers, isLoading } = useSuppliers();
  const archive = useArchiveSupplier();
  const [editing, setEditing] = useState<Supplier | 'new' | null>(null);

  useEffect(() => {
    if (!open) setEditing(null);
  }, [open]);

  return (
    <Drawer
      open={open}
      onClose={onClose}
      size="wide"
      title="Suppliers"
      subtitle="Who you buy from, and how long they take."
    >
      <div className="space-y-4">
        <div className="flex justify-end">
          <Button variant="primary" onClick={() => setEditing('new')}>
            New supplier
          </Button>
        </div>

        {editing !== null && (
          <SupplierEditor
            supplier={editing === 'new' ? null : editing}
            onDone={() => setEditing(null)}
          />
        )}

        <div className="overflow-x-auto rounded-md border border-border">
          <table className="w-full border-collapse text-left text-sm">
            <thead className="border-b border-border bg-muted/40 text-xs text-muted-foreground">
              <tr>
                <th className="px-3 py-2 font-medium">Code</th>
                <th className="px-3 py-2 font-medium">Name</th>
                <th className="px-3 py-2 font-medium">Contact</th>
                <th className="px-3 py-2 text-right font-medium">Lead time</th>
                <th className="px-3 py-2" />
              </tr>
            </thead>
            <tbody>
              {suppliers?.map((supplier) => (
                <tr key={supplier.id} className="border-b border-border last:border-0">
                  <td className="px-3 py-2 font-mono text-xs">{supplier.code}</td>
                  <td className="px-3 py-2">
                    {supplier.name}
                    {supplier.isArchived && (
                      <span className="ml-2">
                        <Badge tone="warning">Archived</Badge>
                      </span>
                    )}
                  </td>
                  <td className="px-3 py-2 text-xs text-muted-foreground">
                    {supplier.contactName ?? supplier.contactEmail ?? '—'}
                  </td>
                  <td className="px-3 py-2 text-right tabular-nums">
                    {supplier.leadTimeDays === null ? (
                      <span className="text-destructive">not set</span>
                    ) : (
                      `${supplier.leadTimeDays} days`
                    )}
                  </td>
                  <td className="px-3 py-2 text-right">
                    <div className="flex justify-end gap-1">
                      <Button variant="ghost" onClick={() => setEditing(supplier)}>
                        Edit
                      </Button>
                      <Button
                        variant="ghost"
                        onClick={() =>
                          archive.mutate(
                            { id: supplier.id, archived: !supplier.isArchived },
                            {
                              onSuccess: () =>
                                toast.success(
                                  supplier.isArchived
                                    ? `${supplier.code} restored`
                                    : `${supplier.code} archived`,
                                ),
                              onError: (err) =>
                                toast.error(
                                  err instanceof ApiError ? err.message : 'Could not do that',
                                ),
                            },
                          )
                        }
                      >
                        {supplier.isArchived ? 'Restore' : 'Archive'}
                      </Button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>

          {isLoading && (
            <p className="px-3 py-8 text-center text-sm text-muted-foreground">Loading…</p>
          )}
          {!isLoading && suppliers?.length === 0 && (
            <EmptyState
              title="No suppliers yet"
              hint="Add one before raising a purchase order."
            />
          )}
        </div>
      </div>
    </Drawer>
  );
}

function SupplierEditor({
  supplier,
  onDone,
}: {
  supplier: Supplier | null;
  onDone: () => void;
}) {
  const isEdit = supplier !== null;
  const create = useCreateSupplier();
  const update = useUpdateSupplier();

  const [code, setCode] = useState(supplier?.code ?? '');
  const [name, setName] = useState(supplier?.name ?? '');
  const [currency, setCurrency] = useState(supplier?.currency ?? 'GBP');
  const [contactName, setContactName] = useState(supplier?.contactName ?? '');
  const [contactEmail, setContactEmail] = useState(supplier?.contactEmail ?? '');
  const [leadTimeDays, setLeadTimeDays] = useState(
    supplier?.leadTimeDays === null || supplier?.leadTimeDays === undefined
      ? ''
      : String(supplier.leadTimeDays),
  );
  const [notes, setNotes] = useState(supplier?.notes ?? '');
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    setError(null);
    const body = {
      name: name.trim(),
      currency: currency.trim().toUpperCase(),
      contactName: contactName.trim() || null,
      contactEmail: contactEmail.trim() || null,
      leadTimeDays: leadTimeDays.trim() === '' ? null : Number(leadTimeDays),
      notes: notes.trim() || null,
    };

    try {
      if (isEdit && supplier) {
        await update.mutateAsync({ id: supplier.id, body });
        toast.success(`${supplier.code} updated`);
      } else {
        await create.mutateAsync({ ...body, code: code.trim().toUpperCase() });
        toast.success(`${code.trim().toUpperCase()} added`);
      }
      onDone();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not save that supplier');
    }
  }

  const valid =
    name.trim().length > 0 &&
    currency.trim().length === 3 &&
    (isEdit || /^[A-Z0-9-]{1,32}$/.test(code.trim().toUpperCase()));

  return (
    <div className="space-y-3 rounded-md border border-border p-4">
      <p className="text-sm font-medium">{isEdit ? `Edit ${supplier.code}` : 'New supplier'}</p>

      <div className="grid gap-3 sm:grid-cols-2">
        {!isEdit && (
          <label className="space-y-1 text-sm">
            <span className="text-muted-foreground">Code</span>
            <Input
              value={code}
              onChange={(event) => setCode(event.target.value.toUpperCase())}
              placeholder="NMILLS"
            />
          </label>
        )}

        <label className="space-y-1 text-sm">
          <span className="text-muted-foreground">Name</span>
          <Input value={name} onChange={(event) => setName(event.target.value)} />
        </label>

        <label className="space-y-1 text-sm">
          <span className="text-muted-foreground">Lead time (days)</span>
          <Input
            type="number"
            min={0}
            value={leadTimeDays}
            onChange={(event) => setLeadTimeDays(event.target.value)}
            placeholder="21"
            className="text-right tabular-nums"
          />
          <span className="block text-xs text-muted-foreground">
            Drives reorder recommendations. A guess beats leaving it blank.
          </span>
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

        <label className="space-y-1 text-sm">
          <span className="text-muted-foreground">Contact name</span>
          <Input value={contactName} onChange={(event) => setContactName(event.target.value)} />
        </label>

        <label className="space-y-1 text-sm">
          <span className="text-muted-foreground">Contact email</span>
          <Input
            type="email"
            value={contactEmail}
            onChange={(event) => setContactEmail(event.target.value)}
          />
        </label>

        <label className="space-y-1 text-sm sm:col-span-2">
          <span className="text-muted-foreground">Notes</span>
          <Input value={notes} onChange={(event) => setNotes(event.target.value)} />
        </label>
      </div>

      {error && (
        <p className="rounded-md border border-destructive/40 bg-destructive/5 px-3 py-2 text-sm text-destructive">
          {error}
        </p>
      )}

      <div className="flex justify-end gap-2">
        <Button onClick={onDone}>Cancel</Button>
        <Button
          variant="primary"
          disabled={!valid || create.isPending || update.isPending}
          onClick={() => void submit()}
        >
          {isEdit ? 'Save supplier' : 'Add supplier'}
        </Button>
      </div>
    </div>
  );
}

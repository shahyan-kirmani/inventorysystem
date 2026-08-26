import { useState } from 'react';
import { toast } from 'sonner';
import { ApiError } from '@/lib/api-client';
import { Badge, Button, Drawer, EmptyState, Input } from '@/components/ui/primitives';
import { useCreateWarehouse, useWarehouses } from './api';

/**
 * Warehouses.
 *
 * Stock is always held somewhere, so at least one has to exist before anything
 * can be received — this is usually the first screen touched on a new system.
 * The one marked default is what forms pre-select.
 *
 * There is no delete: a warehouse is referenced by every ledger row written
 * against it. Archiving is the way to retire one, and it lives on the API for
 * when that is needed.
 */
export function WarehouseManager({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [includeArchived, setIncludeArchived] = useState(false);
  const { data: warehouses, isLoading } = useWarehouses(includeArchived);
  const create = useCreateWarehouse();

  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [city, setCity] = useState('');
  const [postcode, setPostcode] = useState('');
  const [isDefault, setIsDefault] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const noneYet = !isLoading && (warehouses?.length ?? 0) === 0;

  async function submit() {
    setError(null);
    try {
      await create.mutateAsync({
        code: code.trim().toUpperCase(),
        name: name.trim(),
        city: city.trim() || null,
        postcode: postcode.trim() || null,
        // The first one always becomes the default, whatever the box says.
        isDefault: isDefault || noneYet,
      });
      toast.success(`${code.trim().toUpperCase()} added`);
      setCode('');
      setName('');
      setCity('');
      setPostcode('');
      setIsDefault(false);
    } catch (err) {
      const message = err instanceof ApiError ? err.message : 'Could not add that warehouse';
      setError(message);
      toast.error(message);
    }
  }

  const valid = /^[A-Z0-9-]{1,32}$/.test(code.trim().toUpperCase()) && name.trim().length > 0;

  return (
    <Drawer
      open={open}
      onClose={onClose}
      title="Warehouses"
      subtitle="Where stock is held. Every movement names one."
    >
      <div className="space-y-4">
        <div className="space-y-3 rounded-md border border-border p-4">
          <p className="text-sm font-medium">New warehouse</p>

          <div className="grid gap-3 sm:grid-cols-2">
            <label className="space-y-1 text-sm">
              <span className="text-muted-foreground">Code</span>
              <Input
                value={code}
                onChange={(event) => setCode(event.target.value.toUpperCase())}
                placeholder="MAIN"
              />
            </label>

            <label className="space-y-1 text-sm">
              <span className="text-muted-foreground">Name</span>
              <Input
                value={name}
                onChange={(event) => setName(event.target.value)}
                placeholder="Main Warehouse"
              />
            </label>

            <label className="space-y-1 text-sm">
              <span className="text-muted-foreground">City</span>
              <Input value={city} onChange={(event) => setCity(event.target.value)} />
            </label>

            <label className="space-y-1 text-sm">
              <span className="text-muted-foreground">Postcode</span>
              <Input value={postcode} onChange={(event) => setPostcode(event.target.value)} />
            </label>
          </div>

          {noneYet ? (
            <p className="text-xs text-muted-foreground">
              This will be your default warehouse, since it is the first.
            </p>
          ) : (
            <label className="flex items-center gap-2 text-sm text-muted-foreground">
              <input
                type="checkbox"
                checked={isDefault}
                onChange={(event) => setIsDefault(event.target.checked)}
              />
              Make this the default
            </label>
          )}

          {error && (
            <p className="rounded-md border border-destructive/40 bg-destructive/5 px-3 py-2 text-sm text-destructive">
              {error}
            </p>
          )}

          <div className="flex justify-end">
            <Button variant="primary" disabled={!valid || create.isPending} onClick={() => void submit()}>
              Add warehouse
            </Button>
          </div>
        </div>

        <label className="flex items-center gap-2 text-sm text-muted-foreground">
          <input
            type="checkbox"
            checked={includeArchived}
            onChange={(event) => setIncludeArchived(event.target.checked)}
          />
          Show archived
        </label>

        <div className="overflow-x-auto rounded-md border border-border">
          <table className="w-full border-collapse text-left text-sm">
            <thead className="border-b border-border bg-muted/40 text-xs text-muted-foreground">
              <tr>
                <th className="px-3 py-2 font-medium">Code</th>
                <th className="px-3 py-2 font-medium">Name</th>
                <th className="px-3 py-2 font-medium">Where</th>
                <th className="px-3 py-2" />
              </tr>
            </thead>
            <tbody>
              {warehouses?.map((warehouse) => (
                <tr key={warehouse.id} className="border-b border-border last:border-0">
                  <td className="px-3 py-2 font-mono text-xs">{warehouse.code}</td>
                  <td className="px-3 py-2">{warehouse.name}</td>
                  <td className="px-3 py-2 text-xs text-muted-foreground">
                    {[warehouse.city, warehouse.postcode].filter(Boolean).join(', ') || '—'}
                  </td>
                  <td className="px-3 py-2 text-right">
                    {warehouse.isDefault && <Badge>Default</Badge>}
                    {warehouse.isArchived && <Badge tone="warning">Archived</Badge>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>

          {isLoading && (
            <p className="px-3 py-8 text-center text-sm text-muted-foreground">Loading…</p>
          )}
          {noneYet && (
            <EmptyState
              title="No warehouses yet"
              hint="Add one before receiving any stock."
            />
          )}
        </div>
      </div>
    </Drawer>
  );
}

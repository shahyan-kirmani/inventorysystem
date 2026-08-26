import { useState } from 'react';
import { PERMISSIONS, PO_STATUSES, PO_STATUS_LABELS, type PoStatus } from '@inventory/shared';
import { Badge, Button, EmptyState, Input, Select } from '@/components/ui/primitives';
import { useDebounced } from '@/lib/use-debounced';
import { usePurchaseOrders } from '@/features/purchasing/api';
import { PurchaseOrderDrawer } from '@/features/purchasing/po-drawer';
import { PoForm } from '@/features/purchasing/po-form';
import { SupplierManager } from '@/features/purchasing/supplier-manager';
import { ReorderTab } from '@/features/purchasing/reorder';
import { useAuth } from '@/features/auth/auth-context';

const STATUS_TONE: Record<PoStatus, 'neutral' | 'muted' | 'warning'> = {
  draft: 'muted',
  issued: 'neutral',
  partially_received: 'neutral',
  received: 'muted',
  cancelled: 'warning',
};

type Tab = 'orders' | 'reorder';

export function PurchasingPage() {
  const [tab, setTab] = useState<Tab>('orders');
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState<PoStatus | ''>('');
  const [page, setPage] = useState(1);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [poFormOpen, setPoFormOpen] = useState(false);
  const [suppliersOpen, setSuppliersOpen] = useState(false);
  const { can } = useAuth();
  const mayWrite = can(PERMISSIONS.PURCHASING_WRITE);

  const debouncedSearch = useDebounced(search, 300);
  const { data, isLoading } = usePurchaseOrders({
    page,
    pageSize: 25,
    search: debouncedSearch,
    status: status || undefined,
  });

  return (
    <div className="space-y-5 p-8">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold">Purchasing</h1>
          <p className="text-sm text-muted-foreground">
            Issuing an order puts stock in transit; receiving turns it into stock on hand.
          </p>
        </div>

        <div className="flex gap-2">
          <Button onClick={() => setSuppliersOpen(true)}>Suppliers</Button>
          {mayWrite && (
            <Button variant="primary" onClick={() => setPoFormOpen(true)}>
              New purchase order
            </Button>
          )}
        </div>
      </header>

      <nav className="flex gap-1 border-b border-border">
        {(
          [
            ['orders', 'Purchase orders'],
            ['reorder', 'Reorder'],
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

      {tab === 'reorder' && <ReorderTab />}

      {tab === 'orders' && (
        <>
      <div className="flex flex-wrap items-center gap-3">
        <div className="min-w-56 flex-1">
          <Input
            value={search}
            onChange={(event) => {
              setSearch(event.target.value);
              setPage(1);
            }}
            placeholder="Search PO number, reference or supplier…"
          />
        </div>

        <Select
          value={status}
          onChange={(event) => {
            setStatus(event.target.value as PoStatus | '');
            setPage(1);
          }}
        >
          <option value="">All statuses</option>
          {PO_STATUSES.map((value) => (
            <option key={value} value={value}>
              {PO_STATUS_LABELS[value]}
            </option>
          ))}
        </Select>
      </div>

      <div className="overflow-x-auto rounded-[var(--radius)] border border-border">
        <table className="w-full min-w-3xl border-collapse text-left text-sm">
          <thead className="border-b border-border bg-muted/40 text-xs text-muted-foreground">
            <tr>
              <th className="px-4 py-2.5 font-medium">PO</th>
              <th className="px-4 py-2.5 font-medium">Supplier</th>
              <th className="px-4 py-2.5 font-medium">Warehouse</th>
              <th className="px-4 py-2.5 font-medium">Status</th>
              <th className="px-4 py-2.5 text-right font-medium">Ordered</th>
              <th className="px-4 py-2.5 text-right font-medium">Received</th>
              <th className="px-4 py-2.5 text-right font-medium">In transit</th>
              <th className="px-4 py-2.5 text-right font-medium">Total</th>
              <th className="px-4 py-2.5" />
            </tr>
          </thead>
          <tbody>
            {data?.data.map((po) => (
              <tr key={po.id} className="border-b border-border last:border-0 hover:bg-muted/40">
                <td className="px-4 py-2.5 font-mono text-xs">{po.poNumber}</td>
                <td className="px-4 py-2.5">{po.supplierName}</td>
                <td className="px-4 py-2.5 text-muted-foreground">{po.warehouseCode}</td>
                <td className="px-4 py-2.5">
                  <Badge tone={STATUS_TONE[po.status]}>{PO_STATUS_LABELS[po.status]}</Badge>
                </td>
                <td className="px-4 py-2.5 text-right tabular-nums">{po.totalOrdered}</td>
                <td className="px-4 py-2.5 text-right tabular-nums">{po.totalReceived}</td>
                <td className="px-4 py-2.5 text-right font-medium tabular-nums">
                  {po.totalOutstanding}
                </td>
                <td className="px-4 py-2.5 text-right tabular-nums">{po.orderTotal}</td>
                <td className="px-4 py-2.5 text-right">
                  <Button variant="ghost" onClick={() => setSelectedId(po.id)}>
                    Open
                  </Button>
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
            title="No purchase orders"
            hint="Raise one to bring stock in from a supplier."
          />
        )}
      </div>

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
        </>
      )}

      <PoForm open={poFormOpen} onClose={() => setPoFormOpen(false)} />
      <SupplierManager open={suppliersOpen} onClose={() => setSuppliersOpen(false)} />

      <PurchaseOrderDrawer purchaseOrderId={selectedId} onClose={() => setSelectedId(null)} />
    </div>
  );
}

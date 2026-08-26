import { useState } from 'react';
import { ORDER_STATUSES, ORDER_STATUS_LABELS, PERMISSIONS, type OrderStatus } from '@inventory/shared';
import { Badge, Button, EmptyState, Input, Select } from '@/components/ui/primitives';
import { useDebounced } from '@/lib/use-debounced';
import { downloadCsv } from '@/lib/api-client';
import { usePlatforms } from '@/features/listings/api';
import { useOrders } from '@/features/orders/api';
import { OrderDrawer } from '@/features/orders/order-drawer';
import { OrderForm } from '@/features/orders/order-form';
import { useAuth } from '@/features/auth/auth-context';

const STATUS_TONE: Record<OrderStatus, 'neutral' | 'muted' | 'warning'> = {
  draft: 'muted',
  confirmed: 'neutral',
  partially_dispatched: 'neutral',
  dispatched: 'neutral',
  delivered: 'muted',
  partially_returned: 'warning',
  returned: 'warning',
  cancelled: 'warning',
};

export function OrdersPage() {
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState<OrderStatus | ''>('');
  const [platformId, setPlatformId] = useState<number | undefined>();
  const [page, setPage] = useState(1);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  /** null = closed, 'new' = manual entry, a number = edit that draft. */
  const [formFor, setFormFor] = useState<number | 'new' | null>(null);
  const { can } = useAuth();

  const debouncedSearch = useDebounced(search, 300);
  const { data: platforms } = usePlatforms();
  const { data, isLoading } = useOrders({
    page,
    pageSize: 25,
    search: debouncedSearch,
    status: status || undefined,
    platformId,
  });

  return (
    <div className="space-y-5 p-8">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold">Orders</h1>
          <p className="text-sm text-muted-foreground">
            Every order is keyed in by hand. Confirming reserves stock; dispatching sells it and
            snapshots the cost.
          </p>
        </div>

        {can(PERMISSIONS.ORDER_WRITE) && (
          <Button variant="primary" onClick={() => setFormFor('new')}>
            New order
          </Button>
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
            placeholder="Search order number, external id or customer…"
          />
        </div>

        <Select
          value={status}
          onChange={(event) => {
            setStatus(event.target.value as OrderStatus | '');
            setPage(1);
          }}
        >
          <option value="">All statuses</option>
          {ORDER_STATUSES.map((value) => (
            <option key={value} value={value}>
              {ORDER_STATUS_LABELS[value]}
            </option>
          ))}
        </Select>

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
              {platform.name}
            </option>
          ))}
        </Select>

        <Button
          onClick={() =>
            void downloadCsv(
              '/api/orders',
              { search: debouncedSearch, status: status || undefined, platformId },
              'orders.csv',
            )
          }
        >
          Export CSV
        </Button>
      </div>

      <div className="overflow-x-auto rounded-[var(--radius)] border border-border">
        <table className="w-full min-w-3xl border-collapse text-left text-sm">
          <thead className="border-b border-border bg-muted/40 text-xs text-muted-foreground">
            <tr>
              <th className="px-4 py-2.5 font-medium">Order</th>
              <th className="px-4 py-2.5 font-medium">Platform</th>
              <th className="px-4 py-2.5 font-medium">Customer</th>
              <th className="px-4 py-2.5 font-medium">Status</th>
              <th className="px-4 py-2.5 text-right font-medium">Ordered</th>
              <th className="px-4 py-2.5 text-right font-medium">Dispatched</th>
              <th className="px-4 py-2.5 text-right font-medium">Gross</th>
              <th className="px-4 py-2.5" />
            </tr>
          </thead>
          <tbody>
            {data?.data.map((order) => (
              <tr
                key={order.id}
                className="border-b border-border last:border-0 hover:bg-muted/40"
              >
                <td className="px-4 py-2.5">
                  <span className="font-mono text-xs">{order.orderNumber}</span>
                  {order.externalOrderId && (
                    <p className="text-xs text-muted-foreground">{order.externalOrderId}</p>
                  )}
                </td>
                <td className="px-4 py-2.5">{order.platformName}</td>
                <td className="px-4 py-2.5 text-muted-foreground">
                  {order.customerName ?? '—'}
                </td>
                <td className="px-4 py-2.5">
                  <Badge tone={STATUS_TONE[order.status]}>
                    {ORDER_STATUS_LABELS[order.status]}
                  </Badge>
                </td>
                <td className="px-4 py-2.5 text-right tabular-nums">{order.totalOrdered}</td>
                <td className="px-4 py-2.5 text-right tabular-nums">{order.totalDispatched}</td>
                <td className="px-4 py-2.5 text-right tabular-nums">{order.orderGross}</td>
                <td className="px-4 py-2.5 text-right">
                  {order.status === 'draft' && can(PERMISSIONS.ORDER_WRITE) && (
                    <Button variant="ghost" onClick={() => setFormFor(order.id)}>
                      Edit
                    </Button>
                  )}
                  <Button variant="ghost" onClick={() => setSelectedId(order.id)}>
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
          <EmptyState title="No orders" hint="Orders arrive from platforms or are raised here." />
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

      <OrderDrawer orderId={selectedId} onClose={() => setSelectedId(null)} />

      <OrderForm
        open={formFor !== null}
        orderId={typeof formFor === 'number' ? formFor : null}
        onClose={() => setFormFor(null)}
      />
    </div>
  );
}

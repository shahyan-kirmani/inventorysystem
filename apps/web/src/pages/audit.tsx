import { useState } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import type { AuditLog, Paginated } from '@inventory/shared';
import { api } from '@/lib/api-client';
import { Badge, Button, EmptyState, Input } from '@/components/ui/primitives';
import { useDebounced } from '@/lib/use-debounced';

/**
 * The audit log. Every mutation in the system writes one of these through
 * withAudit(), inside the same transaction as the change itself — so a mutation
 * that succeeded always has a row here.
 */
export function AuditPage() {
  const [entityType, setEntityType] = useState('');
  const [page, setPage] = useState(1);

  const debounced = useDebounced(entityType, 300);

  const { data, isLoading } = useQuery({
    queryKey: ['audit', debounced, page],
    queryFn: () =>
      api.get<Paginated<AuditLog>>('/api/admin/audit-logs', {
        query: { entityType: debounced || undefined, page, pageSize: 50 },
      }),
    placeholderData: keepPreviousData,
  });

  return (
    <div className="space-y-5 p-8">
      <header>
        <h1 className="text-2xl font-semibold">Audit log</h1>
        <p className="text-sm text-muted-foreground">
          Every mutation, with who did it and what changed. Written in the same transaction as
          the change, so it cannot drift from reality.
        </p>
      </header>

      <div className="max-w-sm">
        <Input
          value={entityType}
          onChange={(event) => {
            setEntityType(event.target.value);
            setPage(1);
          }}
          placeholder="Filter by entity type, e.g. order, stock_receipt…"
        />
      </div>

      <div className="overflow-x-auto rounded-[var(--radius)] border border-border">
        <table className="w-full min-w-3xl border-collapse text-left text-sm">
          <thead className="border-b border-border bg-muted/40 text-xs text-muted-foreground">
            <tr>
              <th className="px-4 py-2.5 font-medium">When</th>
              <th className="px-4 py-2.5 font-medium">Entity</th>
              <th className="px-4 py-2.5 font-medium">Action</th>
              <th className="px-4 py-2.5 font-medium">User</th>
              <th className="px-4 py-2.5 font-medium">Request</th>
            </tr>
          </thead>
          <tbody>
            {data?.data.map((row) => (
              <tr key={row.id} className="border-b border-border last:border-0">
                <td className="whitespace-nowrap px-4 py-2.5 text-xs text-muted-foreground">
                  {row.createdAt}
                </td>
                <td className="px-4 py-2.5">
                  <span className="font-mono text-xs">{row.entityType}</span>
                  {row.entityId && (
                    <span className="ml-1 text-xs text-muted-foreground">#{row.entityId}</span>
                  )}
                </td>
                <td className="px-4 py-2.5">
                  <Badge tone="muted">{row.action}</Badge>
                </td>
                <td className="px-4 py-2.5 text-xs">{row.userId ?? 'system'}</td>
                <td className="px-4 py-2.5 font-mono text-xs text-muted-foreground">
                  {row.requestId?.slice(0, 8) ?? '—'}
                </td>
              </tr>
            ))}
          </tbody>
        </table>

        {isLoading && (
          <p className="px-4 py-10 text-center text-sm text-muted-foreground">Loading…</p>
        )}
        {!isLoading && data?.data.length === 0 && (
          <EmptyState title="No audit entries match" />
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
    </div>
  );
}

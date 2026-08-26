import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import type { Dashboard, Notification, Paginated } from '@inventory/shared';
import { api } from '@/lib/api-client';
import { Badge, EmptyState } from '@/components/ui/primitives';
import { useAuth } from '@/features/auth/auth-context';

/**
 * The dashboard.
 *
 * Anything that indicates something is WRONG comes first and is styled as a
 * warning — ledger drift, settlement variances, low stock. The pleasant numbers
 * come second. A dashboard that buries a reconciliation failure under a revenue
 * figure is worse than no dashboard.
 */
export function DashboardPage() {
  const { user } = useAuth();

  const { data, isLoading } = useQuery({
    queryKey: ['dashboard'],
    queryFn: () => api.get<Dashboard>('/api/dashboard'),
    refetchInterval: 60_000,
  });

  const { data: notifications } = useQuery({
    queryKey: ['notifications', 'unread'],
    queryFn: () =>
      api.get<Paginated<Notification>>('/api/notifications', {
        query: { unreadOnly: 'true', pageSize: 5 },
      }),
    refetchInterval: 60_000,
  });

  if (isLoading || !data) {
    return (
      <div className="p-8">
        <h1 className="text-2xl font-semibold">Dashboard</h1>
        <p className="mt-2 text-sm text-muted-foreground">Loading…</p>
      </div>
    );
  }

  const problems = [
    {
      show: data.ledgerDrift > 0,
      tone: 'critical' as const,
      title: `${data.ledgerDrift} stock row${data.ledgerDrift === 1 ? '' : 's'} disagree with the ledger`,
      body: 'Something changed stock outside applyMovements. Do not trust these numbers until it is explained.',
      to: '/stock',
    },
    {
      show: data.settlementVariances > 0,
      tone: 'warning' as const,
      title: `${data.settlementVariances} order${data.settlementVariances === 1 ? '' : 's'} settled outside tolerance`,
      body: 'The platform paid something other than what the fee rules predicted.',
      to: '/settlements',
    },
    {
      show: data.unmatchedSettlements > 0,
      tone: 'warning' as const,
      title: `${data.unmatchedSettlements} settlement line${data.unmatchedSettlements === 1 ? '' : 's'} unmatched`,
      body: 'These payments have not been attributed to an order yet.',
      to: '/settlements',
    },
    {
      show: data.lowStockCount > 0,
      tone: 'warning' as const,
      title: `${data.lowStockCount} variant${data.lowStockCount === 1 ? '' : 's'} below the reorder point`,
      body: 'Projected stock has fallen below what demand over the lead time requires.',
      to: '/purchasing',
    },
  ].filter((problem) => problem.show);

  return (
    <div className="space-y-6 p-8">
      <header>
        <h1 className="text-2xl font-semibold">Dashboard</h1>
        <p className="text-sm text-muted-foreground">
          {data.from} to {data.to} · signed in as {user?.email}
        </p>
      </header>

      {problems.length > 0 ? (
        <section className="space-y-2">
          {problems.map((problem) => (
            <Link
              key={problem.title}
              to={problem.to}
              className={`block rounded-[var(--radius)] border p-4 transition hover:bg-muted/40 ${
                problem.tone === 'critical'
                  ? 'border-destructive/50 bg-destructive/5'
                  : 'border-border'
              }`}
            >
              <p
                className={`text-sm font-medium ${
                  problem.tone === 'critical' ? 'text-destructive' : ''
                }`}
              >
                {problem.title}
              </p>
              <p className="text-xs text-muted-foreground">{problem.body}</p>
            </Link>
          ))}
        </section>
      ) : (
        <p className="text-sm text-muted-foreground">
          Nothing needs attention. The ledger reconciles and every settlement line is matched.
        </p>
      )}

      <section className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        <Stat label="Open orders" value={String(data.openOrders)} hint="Confirmed or part-shipped" />
        <Stat
          label="Units dispatched"
          value={String(data.unitsDispatched)}
          hint="In the selected window"
        />
        <Stat label="Revenue" value={data.revenue} hint="From what actually shipped" />
        <Stat
          label="Estimated contribution"
          value={data.estimatedContribution}
          hint="Revenue less fees and snapshotted COGS"
        />
        <Stat
          label="Below reorder point"
          value={String(data.lowStockCount)}
          hint="Projected stock against demand"
        />
        <Stat
          label="Unmatched settlements"
          value={String(data.unmatchedSettlements)}
          hint="Awaiting attribution"
        />
      </section>

      <section className="space-y-2">
        <h2 className="text-sm font-semibold">Recent alerts</h2>
        {!notifications || notifications.data.length === 0 ? (
          <EmptyState title="No unread alerts" />
        ) : (
          <ul className="space-y-1.5">
            {notifications.data.map((alert) => (
              <li
                key={alert.id}
                className="flex items-start justify-between gap-3 rounded-md border border-border px-3 py-2"
              >
                <div className="min-w-0">
                  <p className="truncate text-sm">{alert.title}</p>
                  {alert.body && (
                    <p className="truncate text-xs text-muted-foreground">{alert.body}</p>
                  )}
                </div>
                <Badge tone={alert.severity === 'critical' ? 'warning' : 'muted'}>
                  {alert.severity}
                </Badge>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

function Stat({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="rounded-[var(--radius)] border border-border p-4">
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className="mt-1 text-2xl font-semibold tabular-nums">{value}</p>
      {hint && <p className="mt-0.5 text-xs text-muted-foreground">{hint}</p>}
    </div>
  );
}

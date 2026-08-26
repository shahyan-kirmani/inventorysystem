import { useState } from 'react';
import { PERMISSIONS, type MovementType } from '@inventory/shared';
import { Badge, Button, EmptyState, Input, Select } from '@/components/ui/primitives';
import { useWarehouses } from '@/features/catalog/api';
import {
  MOVEMENT_LABELS,
  useLedger,
  useReconcile,
  useStockLevels,
} from '@/features/inventory/api';
import { useDebounced } from '@/lib/use-debounced';
import { useAuth } from '@/features/auth/auth-context';
import { downloadCsv } from '@/lib/api-client';
import { StockImportDrawer } from '@/features/imports/stock-import-drawer';
import { StockMovementForm } from '@/features/inventory/stock-movement-form';

type Tab = 'levels' | 'ledger';

export function StockPage() {
  const [tab, setTab] = useState<Tab>('levels');
  const [importOpen, setImportOpen] = useState(false);
  const [movement, setMovement] = useState<'receive' | 'adjust' | 'transfer' | null>(null);
  const { can } = useAuth();

  return (
    <div className="space-y-5 p-8">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <h1 className="text-2xl font-semibold">Stock</h1>
          <ReconcileBanner />
        </div>

        <div className="flex flex-wrap gap-2">
          {can(PERMISSIONS.STOCK_RECEIVE) && (
            <Button onClick={() => setMovement('receive')}>Receive</Button>
          )}
          {can(PERMISSIONS.STOCK_ADJUST) && (
            <Button onClick={() => setMovement('adjust')}>Adjust</Button>
          )}
          {can(PERMISSIONS.STOCK_TRANSFER) && (
            <Button onClick={() => setMovement('transfer')}>Transfer</Button>
          )}
          {can(PERMISSIONS.STOCK_ADJUST) && (
            <Button variant="primary" onClick={() => setImportOpen(true)}>
              Import CSV
            </Button>
          )}
        </div>
      </header>

      <nav className="flex gap-1 border-b border-border">
        {(
          [
            ['levels', 'Levels'],
            ['ledger', 'Ledger'],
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

      {tab === 'levels' ? <StockLevels /> : <LedgerView />}

      <StockImportDrawer open={importOpen} onClose={() => setImportOpen(false)} />

      <StockMovementForm
        open={movement !== null}
        mode={movement ?? 'receive'}
        onClose={() => setMovement(null)}
      />
    </div>
  );
}

/**
 * Ledger-versus-stock_items drift is the one thing that should never happen, so
 * it gets a permanent banner rather than being buried in a report.
 */
function ReconcileBanner() {
  const { data } = useReconcile();

  if (!data) return <p className="text-sm text-muted-foreground">Checking the ledger…</p>;

  if (data.ok) {
    return (
      <p className="text-sm text-muted-foreground">
        Ledger reconciles with stock levels.
      </p>
    );
  }

  return (
    <p className="text-sm text-destructive">
      {data.drift.length} stock row{data.drift.length === 1 ? '' : 's'} disagree with the
      ledger. Investigate before trusting these numbers.
    </p>
  );
}

function StockLevels() {
  const [search, setSearch] = useState('');
  const [warehouseId, setWarehouseId] = useState<number | undefined>();
  const [onlyInStock, setOnlyInStock] = useState(false);
  const [page, setPage] = useState(1);

  const debouncedSearch = useDebounced(search, 300);
  const { data: warehouses } = useWarehouses();
  const { data, isLoading } = useStockLevels({
    page,
    pageSize: 25,
    search: debouncedSearch,
    warehouseId,
    onlyInStock,
  });

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <div className="min-w-56 flex-1">
          <Input
            value={search}
            onChange={(event) => {
              setSearch(event.target.value);
              setPage(1);
            }}
            placeholder="Search SKU or product…"
          />
        </div>

        <Select
          value={warehouseId ?? ''}
          onChange={(event) => {
            setWarehouseId(event.target.value ? Number(event.target.value) : undefined);
            setPage(1);
          }}
        >
          <option value="">All warehouses</option>
          {warehouses?.map((warehouse) => (
            <option key={warehouse.id} value={warehouse.id}>
              {warehouse.code} — {warehouse.name}
            </option>
          ))}
        </Select>

        <label className="flex items-center gap-2 text-sm text-muted-foreground">
          <input
            type="checkbox"
            checked={onlyInStock}
            onChange={(event) => {
              setOnlyInStock(event.target.checked);
              setPage(1);
            }}
          />
          Only rows holding stock
        </label>

        <Button
          onClick={() =>
            void downloadCsv(
              '/api/inventory/stock',
              { search: debouncedSearch, warehouseId, onlyInStock },
              'stock-levels.csv',
            )
          }
        >
          Export CSV
        </Button>
      </div>

      <div className="overflow-x-auto rounded-[var(--radius)] border border-border">
        <table className="w-full min-w-3xl border-collapse text-left text-sm">
          <thead className="border-b border-border bg-muted/40 text-muted-foreground">
            <tr>
              <th className="px-4 py-2.5 font-medium">SKU</th>
              <th className="px-4 py-2.5 font-medium">Product</th>
              <th className="px-4 py-2.5 font-medium">Warehouse</th>
              <th className="px-4 py-2.5 text-right font-medium">On hand</th>
              <th className="px-4 py-2.5 text-right font-medium">Reserved</th>
              <th className="px-4 py-2.5 text-right font-medium">Available</th>
              <th className="px-4 py-2.5 text-right font-medium">In transit</th>
              <th className="px-4 py-2.5 text-right font-medium">Avg cost</th>
              <th className="px-4 py-2.5 text-right font-medium">Value</th>
            </tr>
          </thead>
          <tbody>
            {data?.data.map((row) => (
              <tr key={row.id} className="border-b border-border last:border-0 hover:bg-muted/40">
                <td className="px-4 py-2.5 font-mono">{row.sku}</td>
                <td className="px-4 py-2.5">{row.productName}</td>
                <td className="px-4 py-2.5">{row.warehouseCode}</td>
                <td className="px-4 py-2.5 text-right tabular-nums">{row.onHand}</td>
                <td className="px-4 py-2.5 text-right tabular-nums text-muted-foreground">
                  {row.reserved}
                </td>
                <td className="px-4 py-2.5 text-right font-medium tabular-nums">
                  {row.available}
                </td>
                <td className="px-4 py-2.5 text-right tabular-nums text-muted-foreground">
                  {row.inTransit}
                </td>
                <td className="px-4 py-2.5 text-right tabular-nums">{row.avgUnitCost}</td>
                <td className="px-4 py-2.5 text-right tabular-nums">{row.stockValue}</td>
              </tr>
            ))}
          </tbody>
        </table>

        {isLoading && (
          <p className="px-4 py-10 text-center text-sm text-muted-foreground">Loading…</p>
        )}
        {!isLoading && data?.data.length === 0 && (
          <EmptyState title="No stock rows" hint="Receive some stock to get started." />
        )}
      </div>

      <Pager
        page={data?.meta.page ?? 1}
        totalPages={data?.meta.totalPages ?? 1}
        onChange={setPage}
      />
    </div>
  );
}

const MOVEMENT_OPTIONS = Object.entries(MOVEMENT_LABELS) as [MovementType, string][];

function LedgerView() {
  const [movementType, setMovementType] = useState<MovementType | ''>('');
  const [warehouseId, setWarehouseId] = useState<number | undefined>();
  const [page, setPage] = useState(1);

  const { data: warehouses } = useWarehouses();
  const { data, isLoading } = useLedger({
    page,
    pageSize: 50,
    warehouseId,
    movementType: movementType || undefined,
  });

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <Select
          value={movementType}
          onChange={(event) => {
            setMovementType(event.target.value as MovementType | '');
            setPage(1);
          }}
        >
          <option value="">All movement types</option>
          {MOVEMENT_OPTIONS.map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </Select>

        <Select
          value={warehouseId ?? ''}
          onChange={(event) => {
            setWarehouseId(event.target.value ? Number(event.target.value) : undefined);
            setPage(1);
          }}
        >
          <option value="">All warehouses</option>
          {warehouses?.map((warehouse) => (
            <option key={warehouse.id} value={warehouse.id}>
              {warehouse.code}
            </option>
          ))}
        </Select>

        <Button
          onClick={() =>
            void downloadCsv(
              '/api/inventory/ledger',
              { warehouseId, movementType: movementType || undefined },
              'stock-ledger.csv',
            )
          }
        >
          Export CSV
        </Button>

        <p className="text-xs text-muted-foreground">
          Append-only. Corrections appear as new rows, never as edits.
        </p>
      </div>

      <div className="overflow-x-auto rounded-[var(--radius)] border border-border">
        <table className="w-full min-w-3xl border-collapse text-left text-sm">
          <thead className="border-b border-border bg-muted/40 text-muted-foreground">
            <tr>
              <th className="px-4 py-2.5 font-medium">When</th>
              <th className="px-4 py-2.5 font-medium">Type</th>
              <th className="px-4 py-2.5 font-medium">SKU</th>
              <th className="px-4 py-2.5 font-medium">Wh</th>
              <th className="px-4 py-2.5 text-right font-medium">Qty</th>
              <th className="px-4 py-2.5 text-right font-medium">Res</th>
              <th className="px-4 py-2.5 text-right font-medium">On hand after</th>
              <th className="px-4 py-2.5 text-right font-medium">Avg after</th>
              <th className="px-4 py-2.5 font-medium">Reason</th>
              <th className="px-4 py-2.5 font-medium">By</th>
            </tr>
          </thead>
          <tbody>
            {data?.data.map((row) => (
              <tr key={row.id} className="border-b border-border last:border-0 hover:bg-muted/40">
                <td className="whitespace-nowrap px-4 py-2.5 text-xs text-muted-foreground">
                  {row.createdAt}
                </td>
                <td className="px-4 py-2.5">
                  <Badge tone="muted">{MOVEMENT_LABELS[row.movementType]}</Badge>
                </td>
                <td className="px-4 py-2.5 font-mono text-xs">{row.sku}</td>
                <td className="px-4 py-2.5 text-xs">{row.warehouseCode}</td>
                <td
                  className={`px-4 py-2.5 text-right tabular-nums ${
                    row.qtyDelta < 0 ? 'text-destructive' : ''
                  }`}
                >
                  {row.qtyDelta > 0 ? `+${row.qtyDelta}` : row.qtyDelta || ''}
                </td>
                <td className="px-4 py-2.5 text-right tabular-nums text-muted-foreground">
                  {row.reservedDelta > 0 ? `+${row.reservedDelta}` : row.reservedDelta || ''}
                </td>
                <td className="px-4 py-2.5 text-right tabular-nums">{row.onHandAfter}</td>
                <td className="px-4 py-2.5 text-right tabular-nums text-muted-foreground">
                  {row.avgUnitCostAfter}
                </td>
                <td className="max-w-56 truncate px-4 py-2.5 text-xs text-muted-foreground">
                  {row.reason}
                </td>
                <td className="px-4 py-2.5 text-xs text-muted-foreground">{row.userName}</td>
              </tr>
            ))}
          </tbody>
        </table>

        {isLoading && (
          <p className="px-4 py-10 text-center text-sm text-muted-foreground">Loading…</p>
        )}
        {!isLoading && data?.data.length === 0 && (
          <EmptyState title="No movements yet" hint="Every stock change lands here." />
        )}
      </div>

      <Pager
        page={data?.meta.page ?? 1}
        totalPages={data?.meta.totalPages ?? 1}
        onChange={setPage}
      />
    </div>
  );
}

function Pager({
  page,
  totalPages,
  onChange,
}: {
  page: number;
  totalPages: number;
  onChange: (page: number) => void;
}) {
  return (
    <div className="flex items-center justify-end gap-3 text-sm">
      <span className="text-muted-foreground">
        Page {page} of {totalPages}
      </span>
      <Button disabled={page <= 1} onClick={() => onChange(page - 1)}>
        Previous
      </Button>
      <Button disabled={page >= totalPages} onClick={() => onChange(page + 1)}>
        Next
      </Button>
    </div>
  );
}

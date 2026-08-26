import { useState } from 'react';
import type { StockImportMode, StockImportResult } from '@inventory/shared';
import { Drawer, Input, Select } from '@/components/ui/primitives';
import { CsvImportPanel } from '@/components/csv-import-panel';
import { useWarehouses } from '@/features/catalog/api';
import { STOCK_IMPORT_COLUMNS, importStock, useInvalidateAfterImport } from './api';

const MODE_HELP: Record<StockImportMode, string> = {
  receive:
    'qty is a positive receipt at unit_cost. This is the only mode that moves the average cost.',
  adjust: 'qty is a signed change: -3 writes three off, +3 writes three on.',
  set: 'qty is the on-hand you want to end up with. The difference is written as an adjustment.',
};

/**
 * Bulk stock upload. Every row becomes a movement through applyMovements(), so
 * every row lands in the ledger with the reason given here.
 */
export function StockImportDrawer({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [mode, setMode] = useState<StockImportMode>('receive');
  const [reason, setReason] = useState('');
  const [defaultWarehouseId, setDefaultWarehouseId] = useState<number | undefined>();

  const { data: warehouses } = useWarehouses();
  const invalidate = useInvalidateAfterImport();

  return (
    <Drawer
      open={open}
      onClose={onClose}
      title="Import stock"
      subtitle="Preview first — the file is applied all at once or not at all."
    >
      <CsvImportPanel<StockImportResult>
        templatePath="/api/inventory/stock/import/template"
        templateFilename="stock-import-template.csv"
        columns={STOCK_IMPORT_COLUMNS}
        disabled={reason.trim().length < 3}
        run={(csv, dryRun) =>
          importStock({ csv, dryRun, mode, reason: reason.trim(), defaultWarehouseId })
        }
        onImported={() => invalidate.stock()}
        options={
          <div className="space-y-3">
            <label className="flex flex-wrap items-center gap-2 text-sm">
              <span className="text-muted-foreground">How to read qty</span>
              <Select
                value={mode}
                onChange={(event) => setMode(event.target.value as StockImportMode)}
              >
                <option value="receive">Receive at cost</option>
                <option value="adjust">Adjust by</option>
                <option value="set">Set on-hand to</option>
              </Select>
            </label>
            <p className="text-xs text-muted-foreground">{MODE_HELP[mode]}</p>

            <label className="block space-y-1 text-sm">
              <span className="text-muted-foreground">
                Reason (required — it goes on every ledger row)
              </span>
              <Input
                value={reason}
                onChange={(event) => setReason(event.target.value)}
                placeholder="e.g. opening balances from the old spreadsheet"
              />
            </label>

            <label className="flex flex-wrap items-center gap-2 text-sm">
              <span className="text-muted-foreground">Warehouse for rows that leave it blank</span>
              <Select
                value={defaultWarehouseId ?? ''}
                onChange={(event) =>
                  setDefaultWarehouseId(
                    event.target.value ? Number(event.target.value) : undefined,
                  )
                }
              >
                <option value="">None — every row must name one</option>
                {warehouses?.map((warehouse) => (
                  <option key={warehouse.id} value={warehouse.id}>
                    {warehouse.code} — {warehouse.name}
                  </option>
                ))}
              </Select>
            </label>
          </div>
        }
        summary={(result) => (
          <div className="space-y-3">
            <dl className="flex flex-wrap gap-x-8 gap-y-1">
              <Stat label="Rows read" value={String(result.rowsParsed)} />
              <Stat label="Movements" value={String(result.movementsApplied)} />
              <Stat label="Mode" value={result.mode} />
            </dl>

            {result.rows.length > 0 && (
              <div className="max-h-64 overflow-y-auto rounded-md border border-border">
                <table className="w-full border-collapse text-left text-xs">
                  <thead className="border-b border-border bg-muted/40 text-muted-foreground">
                    <tr>
                      <th className="px-3 py-1.5 font-medium">SKU</th>
                      <th className="px-3 py-1.5 font-medium">Warehouse</th>
                      <th className="px-3 py-1.5 text-right font-medium">Before</th>
                      <th className="px-3 py-1.5 text-right font-medium">Change</th>
                      <th className="px-3 py-1.5 text-right font-medium">After</th>
                      <th className="px-3 py-1.5 text-right font-medium">Unit cost</th>
                    </tr>
                  </thead>
                  <tbody>
                    {result.rows.map((row) => (
                      <tr key={row.rowNumber} className="border-b border-border last:border-0">
                        <td className="px-3 py-1.5 font-mono">{row.sku}</td>
                        <td className="px-3 py-1.5">{row.warehouseCode}</td>
                        <td className="px-3 py-1.5 text-right tabular-nums">{row.onHandBefore}</td>
                        <td
                          className={`px-3 py-1.5 text-right tabular-nums ${
                            row.qtyDelta < 0 ? 'text-destructive' : ''
                          }`}
                        >
                          {row.qtyDelta > 0 ? `+${row.qtyDelta}` : row.qtyDelta}
                        </td>
                        <td className="px-3 py-1.5 text-right font-medium tabular-nums">
                          {row.onHandAfter}
                        </td>
                        <td className="px-3 py-1.5 text-right tabular-nums text-muted-foreground">
                          {row.unitCost ?? '—'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}
      />
    </Drawer>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="tabular-nums">{value}</dd>
    </div>
  );
}

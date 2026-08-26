import { useState } from 'react';
import type { ProductImportResult } from '@inventory/shared';
import { Drawer, Select } from '@/components/ui/primitives';
import { CsvImportPanel } from '@/components/csv-import-panel';
import {
  PRODUCT_IMPORT_COLUMNS,
  importProducts,
  useInvalidateAfterImport,
} from './api';

/**
 * Bulk product upload. One row is one variant; rows sharing a `product_name`
 * land on the same product.
 */
export function ProductImportDrawer({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [onExisting, setOnExisting] = useState<'skip' | 'update'>('skip');
  const [createMissingCategories, setCreateMissingCategories] = useState(false);
  const invalidate = useInvalidateAfterImport();

  return (
    <Drawer
      open={open}
      onClose={onClose}
      title="Import products"
      subtitle="Preview first — the file is applied all at once or not at all."
    >
      <CsvImportPanel<ProductImportResult>
        templatePath="/api/catalog/products/import/template"
        templateFilename="product-import-template.csv"
        columns={PRODUCT_IMPORT_COLUMNS}
        run={(csv, dryRun) =>
          importProducts({ csv, dryRun, onExisting, createMissingCategories })
        }
        onImported={() => void invalidate.catalog()}
        options={
          <div className="space-y-3">
            <label className="flex flex-wrap items-center gap-2 text-sm">
              <span className="text-muted-foreground">When a SKU already exists</span>
              <Select
                value={onExisting}
                onChange={(event) => setOnExisting(event.target.value as 'skip' | 'update')}
              >
                <option value="skip">Leave it alone</option>
                <option value="update">Update its details</option>
              </Select>
            </label>

            <label className="flex items-center gap-2 text-sm text-muted-foreground">
              <input
                type="checkbox"
                checked={createMissingCategories}
                onChange={(event) => setCreateMissingCategories(event.target.checked)}
              />
              Create categories named in the file that do not exist yet
            </label>
          </div>
        }
        summary={(result) => (
          <dl className="flex flex-wrap gap-x-8 gap-y-1">
            <Stat label="Rows read" value={result.rowsParsed} />
            <Stat label="Products created" value={result.productsCreated} />
            <Stat label="Variants created" value={result.variantsCreated} />
            <Stat label="Variants updated" value={result.variantsUpdated} />
            <Stat label="Categories created" value={result.categoriesCreated} />
          </dl>
        )}
      />
    </Drawer>
  );
}

function Stat({ label, value }: { label: string; value: number }) {
  return (
    <div>
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="tabular-nums">{value}</dd>
    </div>
  );
}

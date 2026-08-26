import { useQueryClient } from '@tanstack/react-query';
import type {
  ImportProductsBody,
  ImportStockBody,
  ProductImportResult,
  StockImportResult,
} from '@inventory/shared';
import { api } from '@/lib/api-client';

/**
 * The two bulk importers.
 *
 * Neither is a TanStack mutation hook: the panel drives the request itself so it
 * can dry-run and commit from the same call site, and there is nothing to cache
 * about an import. What they do need is to invalidate the caches a successful
 * commit has just made stale.
 */

export function importProducts(body: ImportProductsBody): Promise<ProductImportResult> {
  return api.post<ProductImportResult>('/api/catalog/products/import', body);
}

export function importStock(body: ImportStockBody): Promise<StockImportResult> {
  return api.post<StockImportResult>('/api/inventory/stock/import', body);
}

/** Everything a committed import may have changed. */
export function useInvalidateAfterImport() {
  const queryClient = useQueryClient();

  return {
    catalog: () => queryClient.invalidateQueries({ queryKey: ['catalog'] }),
    stock: () => {
      void queryClient.invalidateQueries({ queryKey: ['inventory'] });
      void queryClient.invalidateQueries({ queryKey: ['dashboard'] });
    },
  };
}

export const PRODUCT_IMPORT_COLUMNS = [
  'product_name',
  'sku',
  'variant_name',
  'category',
  'brand',
  'barcode',
  'gtin',
  'attributes',
  'weight_grams',
  'sku_prefix',
  'description',
] as const;

export const STOCK_IMPORT_COLUMNS = ['sku', 'warehouse', 'qty', 'unit_cost'] as const;

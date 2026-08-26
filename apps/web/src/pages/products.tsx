import { useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  createColumnHelper,
  flexRender,
  getCoreRowModel,
  useReactTable,
} from '@tanstack/react-table';
import { PERMISSIONS, type ProductListItem } from '@inventory/shared';
import { Badge, Button, EmptyState, Input, Select } from '@/components/ui/primitives';
import { VariantDrawer } from '@/features/catalog/variant-drawer';
import { ProductForm } from '@/features/catalog/product-form';
import { CategoryManager } from '@/features/catalog/category-manager';
import { WarehouseManager } from '@/features/catalog/warehouse-manager';
import { ProductImportDrawer } from '@/features/imports/product-import-drawer';
import { flattenCategories, useCategories, useProducts } from '@/features/catalog/api';
import { useDebounced } from '@/lib/use-debounced';
import { useAuth } from '@/features/auth/auth-context';

const columnHelper = createColumnHelper<ProductListItem>();

const PAGE_SIZES = [10, 25, 50, 100];

export function ProductsPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const { can } = useAuth();

  const [search, setSearch] = useState('');
  const [categoryId, setCategoryId] = useState<number | undefined>();
  const [includeSubcategories, setIncludeSubcategories] = useState(true);
  const [includeArchived, setIncludeArchived] = useState(false);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);

  /** null = closed, 'new' = create, a number = edit that product. */
  const [formFor, setFormFor] = useState<number | 'new' | null>(null);
  const [categoriesOpen, setCategoriesOpen] = useState(false);
  const [warehousesOpen, setWarehousesOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);

  // Typing shouldn't fire a request per keystroke.
  const debouncedSearch = useDebounced(search, 300);

  const { data: categories } = useCategories();
  const categoryOptions = useMemo(
    () => flattenCategories(categories ?? []),
    [categories],
  );

  const { data, isLoading, isPlaceholderData } = useProducts({
    page,
    pageSize,
    search: debouncedSearch,
    categoryId,
    includeSubcategories,
    includeArchived,
  });

  // The command palette opens a product by pushing ?product=<id>.
  const openProductId = searchParams.get('product');
  const selectedId = openProductId === null ? null : Number(openProductId);

  function selectProduct(id: number | null) {
    setSearchParams(
      (params) => {
        if (id === null) params.delete('product');
        else params.set('product', String(id));
        return params;
      },
      { replace: true },
    );
  }

  const columns = useMemo(
    () => [
      columnHelper.accessor('name', {
        header: 'Product',
        cell: (info) => (
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span className="truncate font-medium">{info.getValue()}</span>
              {info.row.original.isArchived && <Badge tone="warning">Archived</Badge>}
            </div>
            {info.row.original.brand && (
              <p className="truncate text-xs text-muted-foreground">
                {info.row.original.brand}
              </p>
            )}
          </div>
        ),
      }),
      columnHelper.accessor('skuPrefix', {
        header: 'SKU prefix',
        cell: (info) => <span className="font-mono text-sm">{info.getValue()}</span>,
      }),
      columnHelper.accessor('categoryName', {
        header: 'Category',
        cell: (info) => info.getValue() ?? <span className="text-muted-foreground">—</span>,
      }),
      columnHelper.accessor('activeVariantCount', {
        header: 'Variants',
        cell: (info) => {
          const { variantCount, activeVariantCount } = info.row.original;
          return (
            <span className="text-sm">
              {activeVariantCount}
              {variantCount !== activeVariantCount && (
                <span className="text-muted-foreground"> of {variantCount}</span>
              )}
            </span>
          );
        },
      }),
      columnHelper.display({
        id: 'actions',
        header: '',
        cell: (info) => (
          <div className="flex justify-end gap-1">
            <Button variant="ghost" onClick={() => setFormFor(info.row.original.id)}>
              Edit
            </Button>
            <Button variant="ghost" onClick={() => selectProduct(info.row.original.id)}>
              Variants
            </Button>
          </div>
        ),
      }),
    ],
    // selectProduct is stable enough for this table; the row id is read at click time.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  const table = useReactTable({
    data: data?.data ?? [],
    columns,
    getCoreRowModel: getCoreRowModel(),
    // Paging is done by the API, so the table never slices rows itself.
    manualPagination: true,
    pageCount: data?.meta.totalPages ?? 0,
  });

  const meta = data?.meta;

  return (
    <div className="space-y-5 p-8">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold">Products</h1>
          <p className="text-sm text-muted-foreground">
            {meta ? `${meta.total} product${meta.total === 1 ? '' : 's'}` : 'Loading…'}
            {' · '}
            <span className="text-xs">Press Ctrl/Cmd+K to scan a barcode</span>
          </p>
        </div>

        <div className="flex gap-2">
          <Button onClick={() => setCategoriesOpen(true)}>Categories</Button>
          <Button onClick={() => setWarehousesOpen(true)}>Warehouses</Button>
          {can(PERMISSIONS.CATALOG_WRITE) && (
            <Button onClick={() => setImportOpen(true)}>Import CSV</Button>
          )}
          <Button variant="primary" onClick={() => setFormFor('new')}>
            New product
          </Button>
        </div>
      </header>

      <div className="flex flex-wrap items-center gap-3">
        <div className="min-w-56 flex-1">
          <Input
            value={search}
            onChange={(event) => {
              setSearch(event.target.value);
              setPage(1);
            }}
            placeholder="Search name, SKU prefix or brand…"
          />
        </div>

        <Select
          value={categoryId ?? ''}
          onChange={(event) => {
            setCategoryId(event.target.value ? Number(event.target.value) : undefined);
            setPage(1);
          }}
        >
          <option value="">All categories</option>
          {categoryOptions.map((option) => (
            <option key={option.id} value={option.id}>
              {option.label}
            </option>
          ))}
        </Select>

        <label className="flex items-center gap-2 text-sm text-muted-foreground">
          <input
            type="checkbox"
            checked={includeSubcategories}
            onChange={(event) => setIncludeSubcategories(event.target.checked)}
          />
          Include subcategories
        </label>

        <label className="flex items-center gap-2 text-sm text-muted-foreground">
          <input
            type="checkbox"
            checked={includeArchived}
            onChange={(event) => {
              setIncludeArchived(event.target.checked);
              setPage(1);
            }}
          />
          Show archived
        </label>
      </div>

      <div className="overflow-x-auto rounded-[var(--radius)] border border-border">
        <table className="w-full min-w-3xl border-collapse text-left text-sm">
          <thead className="border-b border-border bg-muted/40">
            {table.getHeaderGroups().map((headerGroup) => (
              <tr key={headerGroup.id}>
                {headerGroup.headers.map((header) => (
                  <th key={header.id} className="px-4 py-2.5 font-medium text-muted-foreground">
                    {header.isPlaceholder
                      ? null
                      : flexRender(header.column.columnDef.header, header.getContext())}
                  </th>
                ))}
              </tr>
            ))}
          </thead>
          <tbody className={isPlaceholderData ? 'opacity-60' : undefined}>
            {table.getRowModel().rows.map((row) => (
              <tr key={row.id} className="border-b border-border last:border-0 hover:bg-muted/40">
                {row.getVisibleCells().map((cell) => (
                  <td key={cell.id} className="px-4 py-3 align-top">
                    {flexRender(cell.column.columnDef.cell, cell.getContext())}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>

        {!isLoading && (data?.data.length ?? 0) === 0 && (
          <EmptyState
            title="No products match"
            hint={
              search
                ? 'Try a different search.'
                : 'Use "New product" above to add your first one.'
            }
          />
        )}
        {isLoading && <p className="px-4 py-10 text-center text-sm text-muted-foreground">Loading…</p>}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3 text-sm">
        <div className="flex items-center gap-2 text-muted-foreground">
          <span>Rows per page</span>
          <Select
            value={pageSize}
            onChange={(event) => {
              setPageSize(Number(event.target.value));
              setPage(1);
            }}
          >
            {PAGE_SIZES.map((size) => (
              <option key={size} value={size}>
                {size}
              </option>
            ))}
          </Select>
        </div>

        <div className="flex items-center gap-3">
          <span className="text-muted-foreground">
            Page {meta?.page ?? 1} of {meta?.totalPages ?? 1}
          </span>
          <Button disabled={(meta?.page ?? 1) <= 1} onClick={() => setPage((p) => p - 1)}>
            Previous
          </Button>
          <Button
            disabled={(meta?.page ?? 1) >= (meta?.totalPages ?? 1)}
            onClick={() => setPage((p) => p + 1)}
          >
            Next
          </Button>
        </div>
      </div>

      <VariantDrawer productId={selectedId} onClose={() => selectProduct(null)} />

      <ProductForm
        open={formFor !== null}
        productId={formFor === 'new' ? null : formFor}
        onClose={() => setFormFor(null)}
      />

      <CategoryManager open={categoriesOpen} onClose={() => setCategoriesOpen(false)} />

      <WarehouseManager open={warehousesOpen} onClose={() => setWarehousesOpen(false)} />

      <ProductImportDrawer open={importOpen} onClose={() => setImportOpen(false)} />
    </div>
  );
}

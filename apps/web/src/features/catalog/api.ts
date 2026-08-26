import {
  useMutation,
  useQuery,
  useQueryClient,
  keepPreviousData,
} from '@tanstack/react-query';
import type {
  BarcodeSearchResult,
  Category,
  CategoryNode,
  CreateCategoryBody,
  CreateProductBody,
  CreateWarehouseBody,
  GenerateVariantsBody,
  GenerateVariantsResult,
  Paginated,
  ProductDetail,
  ProductListItem,
  ProductVariant,
  UpdateCategoryBody,
  UpdateProductBody,
  UpdateVariantBody,
  VariantInput,
  VariantSearchRow,
  Warehouse,
} from '@inventory/shared';
import { api } from '@/lib/api-client';

/** Query keys are structured so a mutation can invalidate exactly what changed. */
export const catalogKeys = {
  all: ['catalog'] as const,
  products: (query: ProductListParams) => ['catalog', 'products', query] as const,
  product: (id: number) => ['catalog', 'product', id] as const,
  variants: (productId: number, includeArchived: boolean) =>
    ['catalog', 'variants', productId, includeArchived] as const,
  categories: (includeArchived: boolean) => ['catalog', 'categories', includeArchived] as const,
  warehouses: (includeArchived: boolean) => ['catalog', 'warehouses', includeArchived] as const,
  barcode: (code: string) => ['catalog', 'barcode', code] as const,
  variantSearch: (params: VariantSearchParams) => ['catalog', 'variant-search', params] as const,
};

export interface ProductListParams {
  page: number;
  pageSize: number;
  search?: string;
  categoryId?: number;
  includeSubcategories?: boolean;
  includeArchived?: boolean;
  sort?: string;
  order?: 'asc' | 'desc';
}

/** Pagination, filtering and sorting all happen on the server. */
export function useProducts(params: ProductListParams) {
  return useQuery({
    queryKey: catalogKeys.products(params),
    queryFn: () =>
      api.get<Paginated<ProductListItem>>('/api/catalog/products', {
        query: {
          page: params.page,
          pageSize: params.pageSize,
          search: params.search || undefined,
          categoryId: params.categoryId,
          includeSubcategories: params.includeSubcategories ? 'true' : undefined,
          includeArchived: params.includeArchived ? 'true' : undefined,
          sort: params.sort,
          order: params.order,
        },
      }),
    // Keeps the previous page on screen while the next one loads.
    placeholderData: keepPreviousData,
  });
}

export function useProduct(id: number | null) {
  return useQuery({
    queryKey: catalogKeys.product(id ?? 0),
    queryFn: () => api.get<ProductDetail>(`/api/catalog/products/${id}`),
    enabled: id !== null,
  });
}

export function useCategories(includeArchived = false) {
  return useQuery({
    queryKey: catalogKeys.categories(includeArchived),
    queryFn: () =>
      api.get<CategoryNode[]>('/api/catalog/categories', {
        query: { includeArchived: includeArchived ? 'true' : undefined },
      }),
    staleTime: 5 * 60_000,
  });
}

export function useWarehouses(includeArchived = false) {
  return useQuery({
    queryKey: catalogKeys.warehouses(includeArchived),
    queryFn: () =>
      api.get<Warehouse[]>('/api/catalog/warehouses', {
        query: { includeArchived: includeArchived ? 'true' : undefined },
      }),
    staleTime: 5 * 60_000,
  });
}

/** Barcode lookup for the command palette. Disabled until a code is entered. */
export function useBarcodeSearch(code: string) {
  return useQuery({
    queryKey: catalogKeys.barcode(code),
    queryFn: () =>
      api.get<BarcodeSearchResult>('/api/search/barcode', { query: { code } }),
    enabled: code.trim().length >= 2,
    retry: false,
    staleTime: 30_000,
  });
}

export function useCreateProduct() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: CreateProductBody) =>
      api.post<ProductDetail>('/api/catalog/products', body),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: catalogKeys.all }),
  });
}

export function useUpdateVariant(productId: number) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, body }: { id: number; body: UpdateVariantBody }) =>
      api.patch<ProductVariant>(`/api/catalog/variants/${id}`, body),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: catalogKeys.product(productId) });
      void queryClient.invalidateQueries({ queryKey: ['catalog', 'products'] });
    },
  });
}

export function useArchiveVariant(productId: number) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, archived }: { id: number; archived: boolean }) =>
      api.post<ProductVariant>(
        `/api/catalog/variants/${id}/${archived ? 'archive' : 'unarchive'}`,
      ),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: catalogKeys.product(productId) });
      void queryClient.invalidateQueries({ queryKey: ['catalog', 'products'] });
    },
  });
}

export function useArchiveProduct() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, archived }: { id: number; archived: boolean }) =>
      api.post<ProductDetail>(
        `/api/catalog/products/${id}/${archived ? 'archive' : 'unarchive'}`,
      ),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: catalogKeys.all }),
  });
}

export function useGenerateVariants(productId: number) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: GenerateVariantsBody) =>
      api.post<GenerateVariantsResult>(
        `/api/catalog/products/${productId}/variants/generate`,
        body,
      ),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: catalogKeys.all }),
  });
}

/** Flattens the category tree into indented options for a <select>. */
export function flattenCategories(
  nodes: CategoryNode[],
  depth = 0,
): { id: number; label: string }[] {
  return nodes.flatMap((node) => [
    { id: node.id, label: `${'  '.repeat(depth)}${node.name}` },
    ...flattenCategories(node.children, depth + 1),
  ]);
}

/* ------------------------------------------------------------- mutations */

export function useUpdateProduct() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, body }: { id: number; body: UpdateProductBody }) =>
      api.patch<ProductDetail>(`/api/catalog/products/${id}`, body),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: catalogKeys.all }),
  });
}

/** Adds one variant to an existing product. */
export function useAddVariant(productId: number) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: VariantInput) =>
      api.post<ProductVariant>(`/api/catalog/products/${productId}/variants`, body),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: catalogKeys.all }),
  });
}

export function useCreateCategory() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: CreateCategoryBody) =>
      api.post<Category>('/api/catalog/categories', body),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: catalogKeys.all }),
  });
}

export function useUpdateCategory() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, body }: { id: number; body: UpdateCategoryBody }) =>
      api.patch<Category>(`/api/catalog/categories/${id}`, body),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: catalogKeys.all }),
  });
}

export function useArchiveCategory() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, archived }: { id: number; archived: boolean }) =>
      api.post<Category>(
        `/api/catalog/categories/${id}/${archived ? 'archive' : 'unarchive'}`,
      ),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: catalogKeys.all }),
  });
}

export function useCreateWarehouse() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: CreateWarehouseBody) =>
      api.post<Warehouse>('/api/catalog/warehouses', body),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: catalogKeys.all }),
  });
}

/* --------------------------------------------------------- variant search */

export interface VariantSearchParams {
  search?: string;
  /** Adds on-hand and available for this warehouse. */
  warehouseId?: number;
  /** Adds this platform's listing id and price. */
  platformId?: number;
  pageSize?: number;
}

/**
 * The flat variant picker. Enabled only once there is something to search on,
 * so opening a form does not pull the entire catalogue.
 */
export function useVariantSearch(params: VariantSearchParams) {
  const search = params.search?.trim() ?? '';

  return useQuery({
    queryKey: catalogKeys.variantSearch({ ...params, search }),
    queryFn: () =>
      api.get<Paginated<VariantSearchRow>>('/api/catalog/variants', {
        query: {
          search: search || undefined,
          warehouseId: params.warehouseId,
          platformId: params.platformId,
          pageSize: params.pageSize ?? 20,
        },
      }),
    enabled: search.length >= 2,
    placeholderData: keepPreviousData,
  });
}

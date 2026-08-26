import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  CostComponentType,
  CreateCostComponentTypeBody,
  CreateVariantCostBody,
  LandedCostBreakdown,
  Paginated,
  PreviewLandedCostBody,
  CreateSupplierBody,
  Supplier,
  UpdateSupplierBody,
  UpdateVariantCostBody,
  VariantCost,
  VariantCostingSummary,
} from '@inventory/shared';
import { api } from '@/lib/api-client';

export const costingKeys = {
  all: ['costing'] as const,
  componentTypes: (includeInactive: boolean) =>
    ['costing', 'component-types', includeInactive] as const,
  suppliers: () => ['costing', 'suppliers'] as const,
  summary: (variantId: number, quantity?: number, supplierId?: number) =>
    ['costing', 'summary', variantId, quantity, supplierId] as const,
  history: (variantId: number) => ['costing', 'history', variantId] as const,
  preview: (body: PreviewLandedCostBody) => ['costing', 'preview', body] as const,
};

export function useComponentTypes(includeInactive = false) {
  return useQuery({
    queryKey: costingKeys.componentTypes(includeInactive),
    queryFn: () =>
      api.get<CostComponentType[]>('/api/costing/component-types', {
        query: { includeInactive: includeInactive ? 'true' : undefined },
      }),
    staleTime: 5 * 60_000,
  });
}

export function useSuppliers() {
  return useQuery({
    queryKey: costingKeys.suppliers(),
    queryFn: () => api.get<Supplier[]>('/api/costing/suppliers'),
    staleTime: 5 * 60_000,
  });
}

/**
 * The combined view. Returns landed cost AND moving-average cost as separate
 * fields — the UI shows them side by side and never adds them together.
 */
export function useVariantCosting(
  variantId: number | null,
  quantity?: number,
  supplierId?: number,
) {
  return useQuery({
    queryKey: costingKeys.summary(variantId ?? 0, quantity, supplierId),
    queryFn: () =>
      api.get<VariantCostingSummary>(`/api/costing/variants/${variantId}/costing`, {
        query: { quantity, supplierId },
      }),
    enabled: variantId !== null,
  });
}

export function useCostHistory(variantId: number | null) {
  return useQuery({
    queryKey: costingKeys.history(variantId ?? 0),
    queryFn: () =>
      api.get<Paginated<VariantCost>>(`/api/costing/variants/${variantId}/cost-history`, {
        query: { pageSize: 50 },
      }),
    enabled: variantId !== null,
  });
}

export function useCreateComponentType() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: CreateCostComponentTypeBody) =>
      api.post<CostComponentType>('/api/costing/component-types', body),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: costingKeys.all }),
  });
}

export function useCreateVariantCost() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: CreateVariantCostBody) =>
      api.post<VariantCost>('/api/costing/variant-costs', body),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: costingKeys.all }),
  });
}

export function useUpdateVariantCost() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, body }: { id: number; body: UpdateVariantCostBody }) =>
      api.patch<VariantCost>(`/api/costing/variant-costs/${id}`, body),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: costingKeys.all }),
  });
}

/**
 * Live landed cost for numbers that have not been saved yet. A POST because the
 * build-up is a body, not a query string — it writes nothing, and the endpoint
 * only requires COST_READ.
 *
 * Pass null while the draft is incomplete and the query stays idle. The previous
 * result is kept on screen while a new one is in flight so the figures do not
 * blink between keystrokes.
 */
export function useLandedCostPreview(body: PreviewLandedCostBody | null) {
  return useQuery({
    queryKey: costingKeys.preview(body ?? { supplierUnitPrice: '0', quantity: 1, lines: [] }),
    queryFn: () =>
      api.post<LandedCostBreakdown>('/api/costing/landed-cost/preview', body as PreviewLandedCostBody),
    enabled: body !== null,
    placeholderData: (previous) => previous,
    staleTime: 60_000,
  });
}

/* ---------------------------------------------------------------- suppliers */

/**
 * Suppliers live under costing because their price is the first input to landed
 * cost, but purchasing is where they are used. Both screens share these hooks.
 */
export function useCreateSupplier() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: CreateSupplierBody) => api.post<Supplier>('/api/costing/suppliers', body),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: costingKeys.all }),
  });
}

export function useUpdateSupplier() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, body }: { id: number; body: UpdateSupplierBody }) =>
      api.patch<Supplier>(`/api/costing/suppliers/${id}`, body),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: costingKeys.all }),
  });
}

export function useArchiveSupplier() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, archived }: { id: number; archived: boolean }) =>
      api.post<Supplier>(`/api/costing/suppliers/${id}/${archived ? 'archive' : 'unarchive'}`),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: costingKeys.all }),
  });
}

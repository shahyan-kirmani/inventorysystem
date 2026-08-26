import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  CreateGoodsReceiptBody,
  CreatePurchaseOrderBody,
  GoodsReceipt,
  Paginated,
  PoStatus,
  PurchaseOrder,
  PurchaseOrderListItem,
  SupplierVariant,
} from '@inventory/shared';
import { api } from '@/lib/api-client';
import { inventoryKeys } from '@/features/inventory/api';

export const purchasingKeys = {
  all: ['purchasing'] as const,
  orders: (params: PurchaseOrderParams) => ['purchasing', 'orders', params] as const,
  order: (id: number) => ['purchasing', 'order', id] as const,
  receipts: (purchaseOrderId?: number) => ['purchasing', 'receipts', purchaseOrderId] as const,
  supplierVariants: (variantId?: number) =>
    ['purchasing', 'supplier-variants', variantId] as const,
};

export interface PurchaseOrderParams {
  page: number;
  pageSize: number;
  status?: PoStatus;
  supplierId?: number;
  search?: string;
}

export function usePurchaseOrders(params: PurchaseOrderParams) {
  return useQuery({
    queryKey: purchasingKeys.orders(params),
    queryFn: () =>
      api.get<Paginated<PurchaseOrderListItem>>('/api/purchasing/purchase-orders', {
        query: {
          page: params.page,
          pageSize: params.pageSize,
          status: params.status,
          supplierId: params.supplierId,
          search: params.search || undefined,
        },
      }),
    placeholderData: keepPreviousData,
  });
}

export function usePurchaseOrder(id: number | null) {
  return useQuery({
    queryKey: purchasingKeys.order(id ?? 0),
    queryFn: () => api.get<PurchaseOrder>(`/api/purchasing/purchase-orders/${id}`),
    enabled: id !== null,
  });
}

export function useGoodsReceipts(purchaseOrderId: number | null) {
  return useQuery({
    queryKey: purchasingKeys.receipts(purchaseOrderId ?? undefined),
    queryFn: () =>
      api.get<Paginated<GoodsReceipt>>('/api/purchasing/goods-receipts', {
        query: { purchaseOrderId: purchaseOrderId ?? undefined, pageSize: 50 },
      }),
    enabled: purchaseOrderId !== null,
  });
}

export function useSupplierVariants(variantId?: number) {
  return useQuery({
    queryKey: purchasingKeys.supplierVariants(variantId),
    queryFn: () =>
      api.get<SupplierVariant[]>('/api/purchasing/supplier-variants', {
        query: { variantId },
      }),
    staleTime: 60_000,
  });
}

/**
 * Purchasing mutations move stock, so they invalidate the inventory caches too —
 * issuing changes in_transit, receiving changes on_hand and average cost.
 */
function useStockAffectingMutation<TVariables, TResult>(
  mutationFn: (variables: TVariables) => Promise<TResult>,
) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn,
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: purchasingKeys.all });
      void queryClient.invalidateQueries({ queryKey: inventoryKeys.all });
    },
  });
}

export function useCreatePurchaseOrder() {
  return useStockAffectingMutation((body: CreatePurchaseOrderBody) =>
    api.post<PurchaseOrder>('/api/purchasing/purchase-orders', body),
  );
}

export function useIssuePurchaseOrder() {
  return useStockAffectingMutation((id: number) =>
    api.post<PurchaseOrder>(`/api/purchasing/purchase-orders/${id}/issue`),
  );
}

export function useCancelPurchaseOrder() {
  return useStockAffectingMutation(({ id, reason }: { id: number; reason: string }) =>
    api.post<PurchaseOrder>(`/api/purchasing/purchase-orders/${id}/cancel`, { reason }),
  );
}

export function useReceiveGoods() {
  return useStockAffectingMutation(
    ({ id, body }: { id: number; body: CreateGoodsReceiptBody }) =>
      api.post<GoodsReceipt>(`/api/purchasing/purchase-orders/${id}/receipts`, body),
  );
}

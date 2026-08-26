import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  CreateAdjustmentBody,
  CreateReceiptBody,
  CreateTransferBody,
  LedgerRow,
  MovementResult,
  MovementType,
  Paginated,
  StockLevelRow,
} from '@inventory/shared';
import { api } from '@/lib/api-client';

export const inventoryKeys = {
  all: ['inventory'] as const,
  stock: (params: StockParams) => ['inventory', 'stock', params] as const,
  ledger: (params: LedgerParams) => ['inventory', 'ledger', params] as const,
  reconcile: () => ['inventory', 'reconcile'] as const,
};

export interface StockParams {
  page: number;
  pageSize: number;
  search?: string;
  warehouseId?: number;
  onlyInStock?: boolean;
  sort?: string;
  order?: 'asc' | 'desc';
}

export interface LedgerParams {
  page: number;
  pageSize: number;
  variantId?: number;
  warehouseId?: number;
  movementType?: MovementType;
  correlationId?: string;
  order?: 'asc' | 'desc';
}

export function useStockLevels(params: StockParams) {
  return useQuery({
    queryKey: inventoryKeys.stock(params),
    queryFn: () =>
      api.get<Paginated<StockLevelRow>>('/api/inventory/stock', {
        query: {
          page: params.page,
          pageSize: params.pageSize,
          search: params.search || undefined,
          warehouseId: params.warehouseId,
          onlyInStock: params.onlyInStock ? 'true' : undefined,
          sort: params.sort,
          order: params.order,
        },
      }),
    placeholderData: keepPreviousData,
  });
}

export function useLedger(params: LedgerParams) {
  return useQuery({
    queryKey: inventoryKeys.ledger(params),
    queryFn: () =>
      api.get<Paginated<LedgerRow>>('/api/inventory/ledger', {
        query: {
          page: params.page,
          pageSize: params.pageSize,
          variantId: params.variantId,
          warehouseId: params.warehouseId,
          movementType: params.movementType,
          correlationId: params.correlationId,
          order: params.order ?? 'desc',
        },
      }),
    placeholderData: keepPreviousData,
  });
}

export function useReconcile() {
  return useQuery({
    queryKey: inventoryKeys.reconcile(),
    queryFn: () =>
      api.get<{ ok: boolean; drift: { variantId: number; warehouseId: number }[] }>(
        '/api/inventory/reconcile',
      ),
    staleTime: 60_000,
  });
}

/** Every stock mutation invalidates both stock levels and the ledger. */
function useStockMutation<TBody>(path: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: TBody) => api.post<MovementResult>(path, body),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: inventoryKeys.all }),
  });
}

export const useCreateAdjustment = () =>
  useStockMutation<CreateAdjustmentBody>('/api/inventory/adjustments');
export const useCreateReceipt = () =>
  useStockMutation<CreateReceiptBody>('/api/inventory/receipts');
export const useCreateTransfer = () =>
  useStockMutation<CreateTransferBody>('/api/inventory/transfers');

export const MOVEMENT_LABELS: Record<MovementType, string> = {
  receipt: 'Receipt',
  adjustment: 'Adjustment',
  reservation: 'Reservation',
  release: 'Release',
  sale: 'Sale',
  return: 'Return',
  write_off: 'Write-off',
  transfer_out: 'Transfer out',
  transfer_in: 'Transfer in',
  in_transit_add: 'In transit +',
  in_transit_remove: 'In transit −',
};

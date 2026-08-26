import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  CreateOrderBody,
  CreateReturnBody,
  CreateShipmentBody,
  Order,
  OrderListItem,
  OrderPayout,
  OrderStatus,
  Paginated,
  ReturnRecord,
  Shipment,
  UpdateOrderBody,
} from '@inventory/shared';
import { api } from '@/lib/api-client';
import { inventoryKeys } from '@/features/inventory/api';

export const orderKeys = {
  all: ['orders'] as const,
  list: (params: OrderParams) => ['orders', 'list', params] as const,
  detail: (id: number) => ['orders', 'detail', id] as const,
  payout: (id: number) => ['orders', 'payout', id] as const,
  shipments: (orderId: number) => ['orders', 'shipments', orderId] as const,
  returns: (orderId: number) => ['orders', 'returns', orderId] as const,
};

export interface OrderParams {
  page: number;
  pageSize: number;
  status?: OrderStatus;
  platformId?: number;
  search?: string;
}

export function useOrders(params: OrderParams) {
  return useQuery({
    queryKey: orderKeys.list(params),
    queryFn: () =>
      api.get<Paginated<OrderListItem>>('/api/orders', {
        query: {
          page: params.page,
          pageSize: params.pageSize,
          status: params.status,
          platformId: params.platformId,
          search: params.search || undefined,
        },
      }),
    placeholderData: keepPreviousData,
  });
}

export function useOrder(id: number | null) {
  return useQuery({
    queryKey: orderKeys.detail(id ?? 0),
    queryFn: () => api.get<Order>(`/api/orders/${id}`),
    enabled: id !== null,
  });
}

/** The payout breakdown, read from the frozen order_fees. */
export function useOrderPayout(id: number | null) {
  return useQuery({
    queryKey: orderKeys.payout(id ?? 0),
    queryFn: () => api.get<OrderPayout>(`/api/orders/${id}/payout`),
    enabled: id !== null,
  });
}

export function useShipments(orderId: number | null) {
  return useQuery({
    queryKey: orderKeys.shipments(orderId ?? 0),
    queryFn: () =>
      api.get<Paginated<Shipment>>('/api/shipments', {
        query: { orderId: orderId ?? undefined, pageSize: 50 },
      }),
    enabled: orderId !== null,
  });
}

export function useReturns(orderId: number | null) {
  return useQuery({
    queryKey: orderKeys.returns(orderId ?? 0),
    queryFn: () =>
      api.get<Paginated<ReturnRecord>>('/api/returns', {
        query: { orderId: orderId ?? undefined, pageSize: 50 },
      }),
    enabled: orderId !== null,
  });
}

/** Order mutations move stock, so they invalidate the inventory caches too. */
function useOrderMutation<TVariables, TResult>(
  mutationFn: (variables: TVariables) => Promise<TResult>,
) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn,
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: orderKeys.all });
      void queryClient.invalidateQueries({ queryKey: inventoryKeys.all });
      void queryClient.invalidateQueries({ queryKey: ['dashboard'] });
    },
  });
}

/**
 * Manual order entry. Every order in this system is keyed in by hand — there is
 * no marketplace integration — so this is the front door for the whole sell
 * side, not a fallback for one.
 */
export const useCreateOrder = () =>
  useOrderMutation((body: CreateOrderBody) => api.post<Order>('/api/orders', body));

/** Drafts only, and supplied lines REPLACE the existing set. */
export const useUpdateOrder = () =>
  useOrderMutation(({ id, body }: { id: number; body: UpdateOrderBody }) =>
    api.patch<Order>(`/api/orders/${id}`, body),
  );

export const useConfirmOrder = () =>
  useOrderMutation((id: number) => api.post<Order>(`/api/orders/${id}/confirm`));

export const useCancelOrder = () =>
  useOrderMutation(({ id, reason }: { id: number; reason: string }) =>
    api.post<Order>(`/api/orders/${id}/cancel`, { reason }),
  );

export const useDispatchOrder = () =>
  useOrderMutation(({ id, body }: { id: number; body: CreateShipmentBody }) =>
    api.post<Shipment>(`/api/orders/${id}/shipments`, body),
  );

export const useCreateReturn = () =>
  useOrderMutation(({ id, body }: { id: number; body: CreateReturnBody }) =>
    api.post<ReturnRecord>(`/api/orders/${id}/returns`, body),
  );

export const useComputeFees = () =>
  useOrderMutation((id: number) => api.post<OrderPayout>(`/api/orders/${id}/fees`, {}));

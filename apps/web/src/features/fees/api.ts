import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  CreateFeeRuleBody,
  CreateFeeTypeBody,
  FeeRule,
  FeeType,
  Paginated,
  UpdateFeeRuleBody,
} from '@inventory/shared';
import { api } from '@/lib/api-client';

export const feeKeys = {
  all: ['fees'] as const,
  types: () => ['fees', 'types'] as const,
  rules: (platformId?: number) => ['fees', 'rules', platformId] as const,
};

export function useFeeTypes() {
  return useQuery({
    queryKey: feeKeys.types(),
    queryFn: () => api.get<FeeType[]>('/api/fee-types'),
    staleTime: 5 * 60_000,
  });
}

export function useFeeRules(platformId?: number) {
  return useQuery({
    queryKey: feeKeys.rules(platformId),
    queryFn: () =>
      api.get<Paginated<FeeRule>>('/api/fee-rules', { query: { platformId, pageSize: 100 } }),
  });
}

function useFeeMutation<TVariables, TResult>(
  mutationFn: (variables: TVariables) => Promise<TResult>,
) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: feeKeys.all }),
  });
}

export function useCreateFeeType() {
  return useFeeMutation((body: CreateFeeTypeBody) => api.post<FeeType>('/api/fee-types', body));
}

export function useCreateFeeRule() {
  return useFeeMutation((body: CreateFeeRuleBody) => api.post<FeeRule>('/api/fee-rules', body));
}

/**
 * Editing a rule never touches an order whose fees were already computed — the
 * numbers are stored on the order, not derived from these rules at read time.
 * Changing a *rate* still wants a new effective-dated rule rather than an edit,
 * so the past and the future both stay correct.
 */
export function useUpdateFeeRule() {
  return useFeeMutation(({ id, body }: { id: number; body: UpdateFeeRuleBody }) =>
    api.patch<FeeRule>(`/api/fee-rules/${id}`, body),
  );
}

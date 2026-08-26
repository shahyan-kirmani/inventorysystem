import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  BulkPriceUpdateBody,
  BulkPriceUpdateResult,
  ChannelMatrix,
  CreateListingBody,
  CreatePlatformBody,
  Listing,
  ListingStatus,
  Paginated,
  Platform,
  UpdateListingBody,
} from '@inventory/shared';
import { api } from '@/lib/api-client';

export const listingKeys = {
  all: ['sales'] as const,
  platforms: (includeArchived: boolean) => ['sales', 'platforms', includeArchived] as const,
  listings: (params: ListingParams) => ['sales', 'listings', params] as const,
  channels: (variantId: number, quantity?: number) =>
    ['sales', 'channels', variantId, quantity] as const,
};

export interface ListingParams {
  page: number;
  pageSize: number;
  platformId?: number;
  status?: ListingStatus;
  search?: string;
}

export function usePlatforms(includeArchived = false) {
  return useQuery({
    queryKey: listingKeys.platforms(includeArchived),
    queryFn: () =>
      api.get<Platform[]>('/api/sales/platforms', {
        query: { includeArchived: includeArchived ? 'true' : undefined },
      }),
    staleTime: 5 * 60_000,
  });
}

export function useListings(params: ListingParams) {
  return useQuery({
    queryKey: listingKeys.listings(params),
    queryFn: () =>
      api.get<Paginated<Listing>>('/api/sales/listings', {
        query: {
          page: params.page,
          pageSize: params.pageSize,
          platformId: params.platformId,
          status: params.status,
          search: params.search || undefined,
        },
      }),
    placeholderData: keepPreviousData,
  });
}

/** The per-variant channel matrix: price and margin per platform. */
export function useChannelMatrix(variantId: number | null, quantity?: number) {
  return useQuery({
    queryKey: listingKeys.channels(variantId ?? 0, quantity),
    queryFn: () =>
      api.get<ChannelMatrix>(`/api/sales/variants/${variantId}/channels`, {
        query: { quantity },
      }),
    enabled: variantId !== null,
  });
}

function useListingMutation<TVariables, TResult>(
  mutationFn: (variables: TVariables) => Promise<TResult>,
) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: listingKeys.all }),
  });
}

export function useCreatePlatform() {
  return useListingMutation((body: CreatePlatformBody) =>
    api.post<Platform>('/api/sales/platforms', body),
  );
}

export function useCreateListing() {
  return useListingMutation((body: CreateListingBody) =>
    api.post<Listing>('/api/sales/listings', body),
  );
}

export function useUpdateListing() {
  return useListingMutation(({ id, body }: { id: number; body: UpdateListingBody }) =>
    api.patch<Listing>(`/api/sales/listings/${id}`, body),
  );
}

/**
 * Bulk pricing. Callers should run it with dryRun first and show the plan — a
 * mistyped percentage across every listing is expensive to undo.
 */
export function useBulkPrice() {
  return useListingMutation((body: BulkPriceUpdateBody) =>
    api.post<BulkPriceUpdateResult>('/api/sales/listings/bulk-price', body),
  );
}

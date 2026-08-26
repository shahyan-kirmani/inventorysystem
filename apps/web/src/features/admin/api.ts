import { useMutation, useQuery, useQueryClient, keepPreviousData } from '@tanstack/react-query';
import type {
  AdminUserListItem,
  Paginated,
  PublicUser,
  RegisterBody,
  RoleCode,
  RoleSummary,
} from '@inventory/shared';
import { api } from '@/lib/api-client';

export const adminKeys = {
  all: ['admin'] as const,
  users: (search: string, page: number) => ['admin', 'users', search, page] as const,
  roles: () => ['admin', 'roles'] as const,
};

export function useAdminUsers(search: string, page: number) {
  return useQuery({
    queryKey: adminKeys.users(search, page),
    queryFn: () =>
      api.get<Paginated<AdminUserListItem>>('/api/admin/users', {
        query: { search: search || undefined, page, pageSize: 25 },
      }),
    placeholderData: keepPreviousData,
  });
}

export function useRoles() {
  return useQuery({
    queryKey: adminKeys.roles(),
    queryFn: () => api.get<RoleSummary[]>('/api/admin/roles'),
  });
}

/** Every mutation here can change who holds what, so all of them refetch both lists. */
function useAdminMutation<TVariables, TResult>(
  fn: (variables: TVariables) => Promise<TResult>,
) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: adminKeys.all }),
  });
}

export function useSetUserRoles() {
  return useAdminMutation(({ userId, roles }: { userId: number; roles: RoleCode[] }) =>
    api.put<PublicUser>(`/api/admin/users/${userId}/roles`, { roles }),
  );
}

export function useSetUserActive() {
  return useAdminMutation(({ userId, isActive }: { userId: number; isActive: boolean }) =>
    api.patch<PublicUser>(`/api/admin/users/${userId}/active`, { isActive }),
  );
}

export function useCreateUser() {
  return useAdminMutation((body: RegisterBody) =>
    api.post<PublicUser>('/api/auth/register', body),
  );
}

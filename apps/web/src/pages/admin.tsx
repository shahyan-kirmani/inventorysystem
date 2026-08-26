import { useState } from 'react';
import { toast } from 'sonner';
import { PERMISSIONS, ROLES, type AdminUserListItem, type RoleCode } from '@inventory/shared';
import { ApiError } from '@/lib/api-client';
import { Badge, Button, Drawer, EmptyState, Input } from '@/components/ui/primitives';
import { useAuth } from '@/features/auth/auth-context';
import { useDebounced } from '@/lib/use-debounced';
import {
  useAdminUsers,
  useCreateUser,
  useRoles,
  useSetUserActive,
  useSetUserRoles,
} from '@/features/admin/api';

type Tab = 'users' | 'roles';

/**
 * Users and roles.
 *
 * Roles are fixed: they are seeded from the permission matrix in
 * packages/shared, so this screen assigns them rather than editing them. The
 * server refuses to demote or deactivate the last active administrator, and the
 * error it returns is shown as-is.
 */
export function AdminPage() {
  const [tab, setTab] = useState<Tab>('users');

  return (
    <div className="space-y-5 p-8">
      <header>
        <h1 className="text-2xl font-semibold">Users &amp; roles</h1>
        <p className="text-sm text-muted-foreground">
          Who can sign in, and what each of them is allowed to do.
        </p>
      </header>

      <nav className="flex gap-1 border-b border-border">
        {(
          [
            ['users', 'Users'],
            ['roles', 'Roles'],
          ] as const
        ).map(([value, label]) => (
          <button
            key={value}
            onClick={() => setTab(value)}
            className={`-mb-px border-b-2 px-4 py-2 text-sm ${
              tab === value
                ? 'border-primary font-medium text-primary'
                : 'border-transparent text-muted-foreground hover:text-foreground'
            }`}
          >
            {label}
          </button>
        ))}
      </nav>

      {tab === 'users' ? <UsersTab /> : <RolesTab />}
    </div>
  );
}

/* -------------------------------------------------------------------- users */

function UsersTab() {
  const { user: me, can } = useAuth();
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [editing, setEditing] = useState<AdminUserListItem | null>(null);
  const [creating, setCreating] = useState(false);

  const debounced = useDebounced(search, 300);
  const { data, isLoading } = useAdminUsers(debounced, page);
  const setActive = useSetUserActive();

  const mayManageRoles = can(PERMISSIONS.ROLE_MANAGE);
  const mayEditUsers = can(PERMISSIONS.USER_WRITE);

  function toggleActive(row: AdminUserListItem): void {
    setActive.mutate(
      { userId: row.id, isActive: !row.isActive },
      {
        onSuccess: () =>
          toast.success(`${row.email} ${row.isActive ? 'disabled' : 'enabled'}`),
        onError: (err) =>
          toast.error(err instanceof ApiError ? err.message : 'Could not change that account'),
      },
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <div className="min-w-56 flex-1">
          <Input
            value={search}
            onChange={(event) => {
              setSearch(event.target.value);
              setPage(1);
            }}
            placeholder="Search name or email…"
          />
        </div>

        {mayEditUsers && (
          <Button variant="primary" onClick={() => setCreating(true)}>
            New user
          </Button>
        )}
      </div>

      <div className="overflow-x-auto rounded-[var(--radius)] border border-border">
        <table className="w-full min-w-3xl border-collapse text-left text-sm">
          <thead className="border-b border-border bg-muted/40 text-xs text-muted-foreground">
            <tr>
              <th className="px-4 py-2.5 font-medium">Name</th>
              <th className="px-4 py-2.5 font-medium">Email</th>
              <th className="px-4 py-2.5 font-medium">Roles</th>
              <th className="px-4 py-2.5 font-medium">Last signed in</th>
              <th className="px-4 py-2.5 font-medium">Status</th>
              <th className="px-4 py-2.5" />
            </tr>
          </thead>
          <tbody>
            {data?.data.map((row) => (
              <tr key={row.id} className="border-b border-border last:border-0">
                <td className="px-4 py-2.5">
                  {row.name}
                  {row.id === me?.id && (
                    <span className="ml-2 text-xs text-muted-foreground">(you)</span>
                  )}
                </td>
                <td className="px-4 py-2.5 text-muted-foreground">{row.email}</td>
                <td className="px-4 py-2.5">
                  <div className="flex flex-wrap gap-1">
                    {row.roles.map((role) => (
                      <Badge key={role}>{role}</Badge>
                    ))}
                  </div>
                </td>
                <td className="px-4 py-2.5 text-xs text-muted-foreground">
                  {row.lastLoginAt ?? 'never'}
                </td>
                <td className="px-4 py-2.5">
                  {row.isActive ? (
                    <Badge>Active</Badge>
                  ) : (
                    <Badge tone="warning">Disabled</Badge>
                  )}
                </td>
                <td className="px-4 py-2.5">
                  <div className="flex justify-end gap-2">
                    {mayManageRoles && (
                      <Button onClick={() => setEditing(row)}>Roles</Button>
                    )}
                    {mayEditUsers && (
                      <Button
                        variant={row.isActive ? 'danger' : 'secondary'}
                        disabled={setActive.isPending}
                        onClick={() => toggleActive(row)}
                      >
                        {row.isActive ? 'Disable' : 'Enable'}
                      </Button>
                    )}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>

        {isLoading && (
          <p className="px-4 py-10 text-center text-sm text-muted-foreground">Loading…</p>
        )}
        {!isLoading && data?.data.length === 0 && <EmptyState title="No users match" />}
      </div>

      <div className="flex items-center justify-end gap-3 text-sm">
        <span className="text-muted-foreground">
          Page {data?.meta.page ?? 1} of {data?.meta.totalPages ?? 1}
        </span>
        <Button disabled={(data?.meta.page ?? 1) <= 1} onClick={() => setPage((p) => p - 1)}>
          Previous
        </Button>
        <Button
          disabled={(data?.meta.page ?? 1) >= (data?.meta.totalPages ?? 1)}
          onClick={() => setPage((p) => p + 1)}
        >
          Next
        </Button>
      </div>

      <RoleEditor user={editing} onClose={() => setEditing(null)} />
      <NewUserDrawer open={creating} onClose={() => setCreating(false)} />
    </div>
  );
}

/* ------------------------------------------------------------- role editor */

function RoleEditor({
  user,
  onClose,
}: {
  user: AdminUserListItem | null;
  onClose: () => void;
}) {
  const { data: roles } = useRoles();
  const setRoles = useSetUserRoles();
  const [selected, setSelected] = useState<RoleCode[] | null>(null);

  // Reset the draft each time a different user is opened.
  const current = selected ?? user?.roles ?? [];

  function toggle(code: RoleCode): void {
    setSelected(
      current.includes(code) ? current.filter((c) => c !== code) : [...current, code],
    );
  }

  function save(): void {
    if (!user) return;
    setRoles.mutate(
      { userId: user.id, roles: current },
      {
        onSuccess: () => {
          toast.success(`${user.email} updated. They will need to sign in again.`);
          setSelected(null);
          onClose();
        },
        onError: (err) =>
          toast.error(err instanceof ApiError ? err.message : 'Could not change those roles'),
      },
    );
  }

  return (
    <Drawer
      open={user !== null}
      onClose={() => {
        setSelected(null);
        onClose();
      }}
      title={user ? `Roles for ${user.name}` : 'Roles'}
      subtitle="Changing roles signs this person out, so the new access takes effect at once."
    >
      <div className="space-y-4">
        <div className="space-y-2">
          {roles?.map((role) => (
            <label
              key={role.code}
              className="flex cursor-pointer gap-3 rounded-md border border-border p-3"
            >
              <input
                type="checkbox"
                className="mt-1"
                checked={current.includes(role.code)}
                onChange={() => toggle(role.code)}
              />
              <span>
                <span className="block text-sm font-medium">{role.name}</span>
                <span className="block text-xs text-muted-foreground">{role.description}</span>
                <span className="mt-1 block text-xs text-muted-foreground">
                  {role.permissions.length} permissions
                </span>
              </span>
            </label>
          ))}
        </div>

        {current.length === 0 && (
          <p className="text-xs text-destructive">A user must keep at least one role.</p>
        )}

        <div className="flex justify-end gap-2">
          <Button
            onClick={() => {
              setSelected(null);
              onClose();
            }}
          >
            Cancel
          </Button>
          <Button
            variant="primary"
            disabled={current.length === 0 || setRoles.isPending}
            onClick={save}
          >
            Save roles
          </Button>
        </div>
      </div>
    </Drawer>
  );
}

/* ---------------------------------------------------------------- new user */

function NewUserDrawer({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [roles, setRoles] = useState<RoleCode[]>([ROLES.WAREHOUSE]);

  const { data: roleList } = useRoles();
  const createUser = useCreateUser();

  function reset(): void {
    setName('');
    setEmail('');
    setPassword('');
    setRoles([ROLES.WAREHOUSE]);
  }

  function submit(): void {
    createUser.mutate(
      { name: name.trim(), email: email.trim(), password, roles },
      {
        onSuccess: () => {
          toast.success(`${email} created`);
          reset();
          onClose();
        },
        onError: (err) =>
          toast.error(err instanceof ApiError ? err.message : 'Could not create that user'),
      },
    );
  }

  const valid =
    name.trim().length > 0 && email.trim().length > 3 && password.length >= 12 && roles.length > 0;

  return (
    <Drawer
      open={open}
      onClose={onClose}
      title="New user"
      subtitle="They sign in with this password and can change it later."
    >
      <div className="space-y-4">
        <label className="block space-y-1 text-sm">
          <span className="text-muted-foreground">Name</span>
          <Input value={name} onChange={(event) => setName(event.target.value)} />
        </label>

        <label className="block space-y-1 text-sm">
          <span className="text-muted-foreground">Email</span>
          <Input
            type="email"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
          />
        </label>

        <label className="block space-y-1 text-sm">
          <span className="text-muted-foreground">Password (at least 12 characters)</span>
          <Input
            type="password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
          />
        </label>

        <fieldset className="space-y-2">
          <legend className="text-sm text-muted-foreground">Roles</legend>
          {roleList?.map((role) => (
            <label key={role.code} className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={roles.includes(role.code)}
                onChange={() =>
                  setRoles(
                    roles.includes(role.code)
                      ? roles.filter((c) => c !== role.code)
                      : [...roles, role.code],
                  )
                }
              />
              {role.name}
            </label>
          ))}
        </fieldset>

        <div className="flex justify-end gap-2">
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" disabled={!valid || createUser.isPending} onClick={submit}>
            Create user
          </Button>
        </div>
      </div>
    </Drawer>
  );
}

/* -------------------------------------------------------------------- roles */

function RolesTab() {
  const { data: roles, isLoading } = useRoles();

  if (isLoading) {
    return <p className="py-10 text-center text-sm text-muted-foreground">Loading…</p>;
  }

  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">
        Roles are defined in code and seeded into the database, so they are the same in every
        environment. Every endpoint checks one of these permission codes.
      </p>

      {roles?.map((role) => (
        <section key={role.code} className="rounded-[var(--radius)] border border-border p-4">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 className="text-sm font-semibold">{role.name}</h2>
            <span className="text-xs text-muted-foreground">
              {role.userCount} user{role.userCount === 1 ? '' : 's'} ·{' '}
              {role.permissions.length} permissions
            </span>
          </div>
          <p className="mt-1 text-sm text-muted-foreground">{role.description}</p>

          <div className="mt-3 flex flex-wrap gap-1">
            {role.permissions.map((permission) => (
              <span
                key={permission}
                className="rounded bg-muted px-1.5 py-0.5 font-mono text-xs text-muted-foreground"
              >
                {permission}
              </span>
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}

import { NavLink, Outlet } from 'react-router-dom';
import {
  BarChart3,
  Boxes,
  ClipboardList,
  Calculator,
  Store,
  Coins,
  LayoutDashboard,
  Package,
  Receipt,
  ShoppingCart,
  Truck,
  Users,
} from 'lucide-react';
import type { PermissionCode } from '@inventory/shared';
import { PERMISSIONS } from '@inventory/shared';
import { cn } from '@/lib/utils';
import { useAuth } from '@/features/auth/auth-context';
import { CommandPalette } from '@/components/command-palette';

interface NavItem {
  to: string;
  label: string;
  icon: typeof Boxes;
  permission: PermissionCode;
}

/** Sidebar entries are filtered by permission, matching the server's checks. */
const NAV: NavItem[] = [
  { to: '/', label: 'Dashboard', icon: LayoutDashboard, permission: PERMISSIONS.ORDER_READ },
  { to: '/products', label: 'Products', icon: Package, permission: PERMISSIONS.CATALOG_READ },
  { to: '/stock', label: 'Stock', icon: Boxes, permission: PERMISSIONS.STOCK_READ },
  { to: '/costing', label: 'Costing', icon: Calculator, permission: PERMISSIONS.COST_READ },
  { to: '/purchasing', label: 'Purchasing', icon: Truck, permission: PERMISSIONS.PURCHASING_READ },
  { to: '/listings', label: 'Listings', icon: Store, permission: PERMISSIONS.LISTING_READ },
  { to: '/orders', label: 'Orders', icon: ShoppingCart, permission: PERMISSIONS.ORDER_READ },
  { to: '/fees', label: 'Fees', icon: Coins, permission: PERMISSIONS.FEE_READ },
  { to: '/settlements', label: 'Settlements', icon: Receipt, permission: PERMISSIONS.SETTLEMENT_READ },
  { to: '/reports', label: 'Reports', icon: BarChart3, permission: PERMISSIONS.REPORT_READ },
  { to: '/audit', label: 'Audit log', icon: ClipboardList, permission: PERMISSIONS.AUDIT_READ },
  { to: '/admin', label: 'Users & roles', icon: Users, permission: PERMISSIONS.USER_READ },
];

export function AppShell() {
  const { user, logout, can } = useAuth();

  return (
    <div className="flex h-full">
      <aside className="flex w-60 shrink-0 flex-col border-r border-border bg-muted/40">
        <div className="border-b border-border px-5 py-4">
          <p className="text-sm font-semibold">Inventory</p>
          <p className="text-xs text-muted-foreground">&amp; Settlement</p>
        </div>

        <nav className="flex-1 space-y-0.5 overflow-y-auto p-3">
          {NAV.filter((item) => can(item.permission)).map((item) => (
            <NavLink
              key={item.to}
              to={item.to}
              end={item.to === '/'}
              className={({ isActive }) =>
                cn(
                  'flex items-center gap-2.5 rounded-md px-3 py-2 text-sm',
                  isActive
                    ? 'bg-primary/10 font-medium text-primary'
                    : 'text-muted-foreground hover:bg-muted hover:text-foreground',
                )
              }
            >
              <item.icon className="size-4" aria-hidden />
              {item.label}
            </NavLink>
          ))}
        </nav>

        <div className="space-y-2 border-t border-border p-3">
          <div className="px-2">
            <p className="truncate text-sm font-medium">{user?.name}</p>
            <p className="truncate text-xs text-muted-foreground">{user?.roles.join(', ')}</p>
          </div>
          <button
            onClick={() => void logout()}
            className="w-full rounded-md px-3 py-1.5 text-left text-sm text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            Sign out
          </button>
        </div>
      </aside>

      <main className="flex-1 overflow-y-auto">
        <Outlet />
      </main>

      {/* Inside the shell so it only exists for signed-in users. */}
      <CommandPalette />
    </div>
  );
}

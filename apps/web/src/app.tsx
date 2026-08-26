import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { QueryClientProvider } from '@tanstack/react-query';
import { Toaster } from 'sonner';
import { queryClient } from '@/lib/query-client';
import { AuthProvider } from '@/features/auth/auth-context';
import { ErrorBoundary } from '@/components/error-boundary';
import { ProtectedRoute } from '@/components/protected-route';
import { AppShell } from '@/layouts/app-shell';
import { LoginPage } from '@/pages/login';
import { DashboardPage } from '@/pages/dashboard';
import { ProductsPage } from '@/pages/products';
import { StockPage } from '@/pages/stock';
import { CostingPage } from '@/pages/costing';
import { PurchasingPage } from '@/pages/purchasing';
import { ListingsPage } from '@/pages/listings';
import { OrdersPage } from '@/pages/orders';
import { SettlementsPage } from '@/pages/settlements';
import { ReportsPage } from '@/pages/reports';
import { FeesPage } from '@/pages/fees';
import { AuditPage } from '@/pages/audit';
import { AdminPage } from '@/pages/admin';
import { NotFoundPage } from '@/pages/not-found';

export function App() {
  return (
    <ErrorBoundary>
      <QueryClientProvider client={queryClient}>
        <BrowserRouter>
          <AuthProvider>
            <Routes>
              <Route path="/login" element={<LoginPage />} />
              <Route
                element={
                  <ProtectedRoute>
                    <AppShell />
                  </ProtectedRoute>
                }
              >
                <Route path="/" element={<DashboardPage />} />
                <Route path="/products" element={<ProductsPage />} />
                <Route path="/stock" element={<StockPage />} />
                <Route path="/costing" element={<CostingPage />} />
                <Route path="/purchasing" element={<PurchasingPage />} />
                <Route path="/listings" element={<ListingsPage />} />
                <Route path="/orders" element={<OrdersPage />} />
                <Route path="/fees" element={<FeesPage />} />
                <Route path="/settlements" element={<SettlementsPage />} />
                <Route path="/reports" element={<ReportsPage />} />
                <Route path="/audit" element={<AuditPage />} />
                <Route path="/admin" element={<AdminPage />} />
                <Route path="/404" element={<NotFoundPage />} />
                <Route path="*" element={<Navigate to="/404" replace />} />
              </Route>
            </Routes>
            <Toaster richColors position="top-right" />
          </AuthProvider>
        </BrowserRouter>
      </QueryClientProvider>
    </ErrorBoundary>
  );
}

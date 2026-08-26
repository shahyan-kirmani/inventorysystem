import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { Navigate, useNavigate } from 'react-router-dom';
import { toast } from 'sonner';
import { loginBody, type LoginBody } from '@inventory/shared';
import { ApiError } from '@/lib/api-client';
import { useAuth } from '@/features/auth/auth-context';

export function LoginPage() {
  const { login, status } = useAuth();
  const navigate = useNavigate();
  const [submitting, setSubmitting] = useState(false);

  const form = useForm<LoginBody>({
    resolver: zodResolver(loginBody),
    defaultValues: { email: '', password: '' },
  });

  if (status === 'authenticated') return <Navigate to="/" replace />;

  const onSubmit = form.handleSubmit(async (values) => {
    setSubmitting(true);
    try {
      await login(values.email, values.password);
      navigate('/', { replace: true });
    } catch (err) {
      const message =
        err instanceof ApiError ? err.message : 'Could not reach the server. Try again.';
      form.setError('password', { message });
      toast.error(message);
    } finally {
      setSubmitting(false);
    }
  });

  return (
    <div className="flex min-h-full items-center justify-center px-4">
      <form
        onSubmit={onSubmit}
        className="w-full max-w-sm space-y-5 rounded-[var(--radius)] border border-border bg-background p-8"
      >
        <div className="space-y-1">
          <h1 className="text-xl font-semibold">Inventory &amp; Settlement</h1>
          <p className="text-sm text-muted-foreground">Sign in to continue.</p>
        </div>

        <label className="block space-y-1.5 text-sm">
          <span className="font-medium">Email</span>
          <input
            {...form.register('email')}
            type="email"
            autoComplete="username"
            className="w-full rounded-md border border-border bg-background px-3 py-2 outline-none focus:border-primary"
          />
          {form.formState.errors.email && (
            <span className="block text-xs text-destructive">
              {form.formState.errors.email.message}
            </span>
          )}
        </label>

        <label className="block space-y-1.5 text-sm">
          <span className="font-medium">Password</span>
          <input
            {...form.register('password')}
            type="password"
            autoComplete="current-password"
            className="w-full rounded-md border border-border bg-background px-3 py-2 outline-none focus:border-primary"
          />
          {form.formState.errors.password && (
            <span className="block text-xs text-destructive">
              {form.formState.errors.password.message}
            </span>
          )}
        </label>

        <button
          type="submit"
          disabled={submitting}
          className="w-full rounded-md bg-primary px-3 py-2 text-sm font-medium text-primary-foreground disabled:opacity-60"
        >
          {submitting ? 'Signing in…' : 'Sign in'}
        </button>
      </form>
    </div>
  );
}

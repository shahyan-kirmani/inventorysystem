import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import type { AuthResponse, PermissionCode, PublicUser } from '@inventory/shared';
import { api, setAccessToken, setUnauthenticatedHandler } from '@/lib/api-client';
import { queryClient } from '@/lib/query-client';

interface AuthState {
  user: PublicUser | null;
  status: 'loading' | 'authenticated' | 'anonymous';
  login: (email: string, password: string) => Promise<void>;
  logout: () => Promise<void>;
  can: (permission: PermissionCode) => boolean;
}

const AuthContext = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<PublicUser | null>(null);
  const [status, setStatus] = useState<AuthState['status']>('loading');

  const clear = useCallback(() => {
    setAccessToken(null);
    setUser(null);
    setStatus('anonymous');
    queryClient.clear();
  }, []);

  // On boot the access token is gone (memory only) but the refresh cookie may
  // still be valid, so try once to restore the session.
  useEffect(() => {
    setUnauthenticatedHandler(clear);
    let cancelled = false;

    (async () => {
      try {
        const session = await api.post<AuthResponse>('/api/auth/refresh');
        if (cancelled) return;
        setAccessToken(session.accessToken);
        setUser(session.user);
        setStatus('authenticated');
      } catch {
        if (!cancelled) clear();
      }
    })();

    return () => {
      cancelled = true;
      setUnauthenticatedHandler(null);
    };
  }, [clear]);

  const login = useCallback(async (email: string, password: string) => {
    const session = await api.post<AuthResponse>('/api/auth/login', { email, password });
    setAccessToken(session.accessToken);
    setUser(session.user);
    setStatus('authenticated');
  }, []);

  const logout = useCallback(async () => {
    try {
      await api.post('/api/auth/logout');
    } finally {
      clear();
    }
  }, [clear]);

  const value = useMemo<AuthState>(() => {
    const granted = new Set(user?.permissions ?? []);
    return {
      user,
      status,
      login,
      logout,
      can: (permission) => granted.has(permission),
    };
  }, [user, status, login, logout]);

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthState {
  const context = useContext(AuthContext);
  if (!context) throw new Error('useAuth must be used inside AuthProvider');
  return context;
}

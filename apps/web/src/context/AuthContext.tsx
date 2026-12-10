import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { api, API_BASE_URL, setCsrfToken } from '../lib/api';

export interface AuthUser {
  id: string;
  email: string;
  name: string;
  role: 'USER' | 'ADMIN';
  avatarColor: string;
  notifyOnShare: boolean;
  notifyOnRevoke: boolean;
  notifyOnExpiry: boolean;
  notifyOnPayment: boolean;
}

export interface PlanInfo {
  id: string;
  code: 'FREE' | 'PRO' | 'BUSINESS';
  name: string;
  description: string;
  priceInrPaise: number;
  currency: string;
  maxStorageBytes: number;
  maxFileSizeBytes: number;
  features: string[];
}

export interface UserEntitlements {
  plan: PlanInfo;
  subscriptionStatus: string;
  currentPeriodStart: string | null;
  currentPeriodEnd: string | null;
  cancelAtPeriodEnd: boolean;
  storageUsedBytes: number;
  storagePercent: number;
}

export interface OnboardingProgress {
  uploadedDocument: boolean;
  sharedDocument: boolean;
  reviewedAuditLog: boolean;
  configuredSecurity: boolean;
  dismissedAt: string | null;
}

interface AuthContextValue {
  user: AuthUser | null;
  entitlements: UserEntitlements | null;
  onboarding: OnboardingProgress | null;
  isLoading: boolean;
  refreshMe: () => Promise<void>;
  setSessionPayload: (payload: {
    user: AuthUser;
    csrfToken: string;
    entitlements?: UserEntitlements | null;
    onboarding?: OnboardingProgress | null;
  }) => void;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const queryClient = useQueryClient();
  const [user, setUser] = useState<AuthUser | null>(null);
  const [entitlements, setEntitlements] = useState<UserEntitlements | null>(null);
  const [onboarding, setOnboarding] = useState<OnboardingProgress | null>(null);
  const [isLoading, setIsLoading] = useState(true);

  const refreshMe = useCallback(async () => {
    try {
      const res = await api.get('/api/auth/me');
      setUser(res.data.user);
      setCsrfToken(res.data.csrfToken);
      setEntitlements(res.data.entitlements ?? null);
      setOnboarding(res.data.onboarding ?? null);
    } catch {
      setUser(null);
      setCsrfToken(null);
      setEntitlements(null);
      setOnboarding(null);
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    refreshMe();
  }, [refreshMe]);

  // Real-time SSE connection for notifications, instant share revocation UI updates & dashboard sync
  useEffect(() => {
    if (!user) return;
    const es = new EventSource(`${API_BASE_URL}/api/events`, { withCredentials: true });

    const invalidateAll = () => {
      queryClient.invalidateQueries({ queryKey: ['dashboard'] });
      queryClient.invalidateQueries({ queryKey: ['notifications'] });
    };

    es.addEventListener('notification:new', () => {
      queryClient.invalidateQueries({ queryKey: ['notifications'] });
      queryClient.invalidateQueries({ queryKey: ['dashboard'] });
    });
    es.addEventListener('share:created', () => {
      queryClient.invalidateQueries({ queryKey: ['shared-documents'] });
      invalidateAll();
    });
    es.addEventListener('share:updated', () => {
      queryClient.invalidateQueries({ queryKey: ['shared-documents'] });
      queryClient.invalidateQueries({ queryKey: ['document'] });
      invalidateAll();
    });
    es.addEventListener('share:revoked', () => {
      queryClient.invalidateQueries({ queryKey: ['shared-documents'] });
      queryClient.invalidateQueries({ queryKey: ['document'] });
      invalidateAll();
    });
    es.addEventListener('document:deleted', () => {
      queryClient.invalidateQueries({ queryKey: ['shared-documents'] });
      queryClient.invalidateQueries({ queryKey: ['document'] });
      invalidateAll();
    });
    es.addEventListener('task:updated', () => {
      queryClient.invalidateQueries({ queryKey: ['tasks'] });
      invalidateAll();
    });
    es.addEventListener('subscription:updated', () => {
      refreshMe();
      queryClient.invalidateQueries({ queryKey: ['payments-history'] });
      invalidateAll();
    });

    return () => {
      es.close();
    };
  }, [user, queryClient, refreshMe]);

  const setSessionPayload = useCallback(
    (payload: {
      user: AuthUser;
      csrfToken: string;
      entitlements?: UserEntitlements | null;
      onboarding?: OnboardingProgress | null;
    }) => {
      setUser(payload.user);
      setCsrfToken(payload.csrfToken);
      if (payload.entitlements !== undefined) setEntitlements(payload.entitlements);
      if (payload.onboarding !== undefined) setOnboarding(payload.onboarding);
      setIsLoading(false);
    },
    [],
  );

  const logout = useCallback(async () => {
    try {
      await api.post('/api/auth/logout');
    } finally {
      setUser(null);
      setCsrfToken(null);
      setEntitlements(null);
      setOnboarding(null);
      queryClient.clear();
    }
  }, [queryClient]);

  return (
    <AuthContext.Provider
      value={{
        user,
        entitlements,
        onboarding,
        isLoading,
        refreshMe,
        setSessionPayload,
        logout,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used within AuthProvider');
  return ctx;
}

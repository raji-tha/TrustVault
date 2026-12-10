import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Activity,
  Bell,
  CheckSquare,
  FileText,
  Share2,
  Upload,
  Users,
} from 'lucide-react';
import { api, extractErrorMessage, formatBytes } from '../lib/api';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import {
  Button,
  ErrorState,
  PlanBadge,
  ProgressBar,
  Skeleton,
  Stepper,
} from '../components/ui';

interface DashboardResponse {
  stats: {
    totalOwnedDocuments: number;
    activeSharesCount: number;
    receivedDocumentsCount: number;
    openTasksCount: number;
    unreadNotificationsCount: number;
  };
  entitlements: {
    plan: {
      code: 'FREE' | 'PRO' | 'BUSINESS';
      name: string;
      maxStorageBytes: number;
    };
    storageUsedBytes: number;
    storagePercent: number;
  };
  recentActivity: Array<{
    id: string;
    sequence: number;
    action: string;
    documentTitleSnapshot: string | null;
    timestamp: string;
  }>;
  onboardingProgress: {
    uploadedDocument: boolean;
    sharedDocument: boolean;
    reviewedAuditLog: boolean;
    configuredSecurity: boolean;
    dismissedAt: string | null;
  } | null;
  openTasks: Array<{
    id: string;
    title: string;
    priority: string;
    status: string;
    dueDate: string | null;
    isSystemGenerated: boolean;
  }>;
}

export function DashboardPage() {
  const { user, refreshMe } = useAuth();
  const { pushToast } = useToast();
  const queryClient = useQueryClient();

  const query = useQuery({
    queryKey: ['dashboard'],
    queryFn: async () => {
      const res = await api.get('/api/dashboard/stats');
      return res.data as DashboardResponse;
    },
  });

  const dismissOnboarding = useMutation({
    mutationFn: async () => {
      await api.patch('/api/onboarding', { dismiss: true });
    },
    onSuccess: async () => {
      await refreshMe();
      queryClient.invalidateQueries({ queryKey: ['dashboard'] });
      pushToast({ title: 'Checklist dismissed', variant: 'info' });
    },
  });

  if (query.isLoading) {
    return (
      <div className="space-y-6">
        <Skeleton className="h-10 w-64" />
        <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <Skeleton className="h-28" />
          <Skeleton className="h-28" />
          <Skeleton className="h-28" />
          <Skeleton className="h-28" />
        </div>
        <Skeleton className="h-64" />
      </div>
    );
  }

  if (query.isError || !query.data) {
    return (
      <ErrorState
        message={extractErrorMessage(query.error, 'Could not load dashboard')}
        onRetry={() => query.refetch()}
      />
    );
  }

  const { stats, entitlements, recentActivity, onboardingProgress, openTasks } = query.data;
  const showOnboarding = onboardingProgress && !onboardingProgress.dismissedAt;

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-ink-900">Welcome, {user?.name}</h1>
          <p className="text-sm text-ink-500 mt-0.5">
            Your zero-trust vault overview, live access state, and audit ledger.
          </p>
        </div>
        <div className="flex items-center gap-3">
          <Link to="/upload">
            <Button variant="primary">
              <Upload className="w-4 h-4" />
              Upload Document
            </Button>
          </Link>
          {entitlements.plan.code === 'FREE' && (
            <Link to="/plans">
              <Button variant="accent">Upgrade Plan</Button>
            </Link>
          )}
        </div>
      </div>

      {/* Onboarding Checklist (persisted in PostgreSQL) */}
      {showOnboarding && (
        <section className="vault-card p-5 space-y-4 border-l-4 border-l-accent-400">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div>
              <h2 className="text-base font-semibold text-ink-900">Getting Started Checklist</h2>
              <p className="text-xs text-ink-500">
                Progress is saved permanently as you use TrustVault.
              </p>
            </div>
            <Button
              variant="ghost"
              size="sm"
              loading={dismissOnboarding.isPending}
              onClick={() => dismissOnboarding.mutate()}
            >
              Dismiss
            </Button>
          </div>
          <Stepper
            steps={[
              { label: 'Upload your first document', completed: onboardingProgress.uploadedDocument },
              { label: 'Share it securely', completed: onboardingProgress.sharedDocument },
              { label: 'Verify your audit log', completed: onboardingProgress.reviewedAuditLog },
              { label: 'Configure security settings', completed: onboardingProgress.configuredSecurity },
            ]}
          />
        </section>
      )}

      {/* Stat Cards */}
      <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <Link to="/documents" className="vault-card p-5 hover:border-primary-600 transition-colors">
          <div className="flex items-center justify-between text-ink-500 text-xs font-semibold uppercase">
            <span>My Documents</span>
            <FileText className="w-4 h-4 text-primary-600" />
          </div>
          <p className="text-2xl font-bold text-ink-900 mt-2">{stats.totalOwnedDocuments}</p>
          <p className="text-xs text-ink-500 mt-1">Stored privately in vault</p>
        </Link>

        <Link to="/shares" className="vault-card p-5 hover:border-primary-600 transition-colors">
          <div className="flex items-center justify-between text-ink-500 text-xs font-semibold uppercase">
            <span>Active Shares</span>
            <Share2 className="w-4 h-4 text-primary-600" />
          </div>
          <p className="text-2xl font-bold text-ink-900 mt-2">{stats.activeSharesCount}</p>
          <p className="text-xs text-ink-500 mt-1">Revocable anytime</p>
        </Link>

        <Link to="/shared" className="vault-card p-5 hover:border-primary-600 transition-colors">
          <div className="flex items-center justify-between text-ink-500 text-xs font-semibold uppercase">
            <span>Shared With Me</span>
            <Users className="w-4 h-4 text-primary-600" />
          </div>
          <p className="text-2xl font-bold text-ink-900 mt-2">{stats.receivedDocumentsCount}</p>
          <p className="text-xs text-ink-500 mt-1">Authorized active access</p>
        </Link>

        <div className="vault-card p-5 flex flex-col justify-between">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold uppercase text-ink-500">Current Plan</span>
            <PlanBadge code={entitlements.plan.code} />
          </div>
          <p className="text-lg font-bold text-ink-900 mt-2">{entitlements.plan.name}</p>
          <div className="mt-2">
            <ProgressBar
              percent={entitlements.storagePercent}
              label={`${formatBytes(entitlements.storageUsedBytes)} of ${formatBytes(
                entitlements.plan.maxStorageBytes,
              )} used`}
            />
          </div>
        </div>
      </div>

      {/* Main 2-column content: Recent Activity + Open Tasks & Notifications */}
      <div className="grid lg:grid-cols-12 gap-6">
        <section className="lg:col-span-7 vault-card p-5 space-y-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Activity className="w-4 h-4 text-primary-600" />
              <h2 className="text-base font-semibold text-ink-900">Recent Audit Activity</h2>
            </div>
            <Link to="/audit" className="text-xs font-semibold text-primary-600 hover:text-primary-700">
              Full Audit Trail →
            </Link>
          </div>

          {recentActivity.length === 0 ? (
            <p className="text-sm text-ink-500 py-6 text-center">No audit events recorded yet.</p>
          ) : (
            <ul className="divide-y divide-line">
              {recentActivity.map((ev) => (
                <li key={ev.id} className="py-3 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <span className="inline-block px-2 py-0.5 rounded bg-primary-50 text-primary-700 text-xs font-semibold mr-2">
                      {ev.action}
                    </span>
                    <span className="text-sm text-ink-900 truncate">
                      {ev.documentTitleSnapshot || 'Account / Security Event'}
                    </span>
                  </div>
                  <span className="text-xs text-ink-500 shrink-0">
                    {new Date(ev.timestamp).toLocaleString()}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="lg:col-span-5 space-y-4">
          <div className="vault-card p-5 space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Bell className="w-4 h-4 text-primary-600" />
                <h2 className="text-base font-semibold text-ink-900">Attention Summary</h2>
              </div>
              <Link to="/tasks" className="text-xs font-semibold text-primary-600 hover:text-primary-700">
                Open Tasks & Alerts →
              </Link>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="rounded-[8px] bg-accent-50 border border-accent-400/50 p-3">
                <p className="text-xs text-ink-500 font-medium">Unread Alerts</p>
                <p className="text-xl font-bold text-primary-900 mt-1">
                  {stats.unreadNotificationsCount}
                </p>
              </div>
              <div className="rounded-[8px] bg-primary-50 border border-primary-100 p-3">
                <p className="text-xs text-ink-500 font-medium">Open Tasks</p>
                <p className="text-xl font-bold text-primary-900 mt-1">{stats.openTasksCount}</p>
              </div>
            </div>
          </div>

          <div className="vault-card p-5 space-y-3">
            <div className="flex items-center gap-2">
              <CheckSquare className="w-4 h-4 text-primary-600" />
              <h2 className="text-base font-semibold text-ink-900">Open Tasks</h2>
            </div>
            {openTasks.length === 0 ? (
              <p className="text-sm text-ink-500 py-4 text-center">No open tasks.</p>
            ) : (
              <ul className="space-y-2">
                {openTasks.map((t) => (
                  <li
                    key={t.id}
                    className="p-2.5 rounded-[8px] border border-line flex items-center justify-between gap-2"
                  >
                    <div className="min-w-0">
                      <p className="text-sm font-medium text-ink-900 truncate">{t.title}</p>
                      <p className="text-xs text-ink-500">
                        {t.isSystemGenerated ? 'System alert' : 'Personal task'} • {t.priority}
                      </p>
                    </div>
                    <Link
                      to="/tasks"
                      className="text-xs font-semibold text-primary-600 hover:underline shrink-0"
                    >
                      Manage
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}

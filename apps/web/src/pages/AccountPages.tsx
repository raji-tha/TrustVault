import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { KeyRound, Laptop, ShieldAlert, ShieldCheck, User } from 'lucide-react';
import { api, extractErrorMessage, formatBytes, setCsrfToken } from '../lib/api';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import {
  Button,
  ConfirmDialog,
  DataTable,
  ErrorState,
  Input,
  PermissionChip,
  PlanBadge,
  Skeleton,
} from '../components/ui';

const AVATAR_COLORS = ['#6D28D9', '#2E1065', '#5B21B6', '#0F766E', '#B45309'];

export function UserProfilePage() {
  const { user, refreshMe } = useAuth();
  const { pushToast } = useToast();

  const [name, setName] = useState(user?.name || '');
  const [avatarColor, setAvatarColor] = useState(user?.avatarColor || '#6D28D9');
  const [notifyOnShare, setNotifyOnShare] = useState(user?.notifyOnShare ?? true);
  const [notifyOnRevoke, setNotifyOnRevoke] = useState(user?.notifyOnRevoke ?? true);
  const [notifyOnExpiry, setNotifyOnExpiry] = useState(user?.notifyOnExpiry ?? true);
  const [notifyOnPayment, setNotifyOnPayment] = useState(user?.notifyOnPayment ?? true);

  const saveMutation = useMutation({
    mutationFn: async () => {
      await api.patch('/api/profile', {
        name,
        avatarColor,
        notifyOnShare,
        notifyOnRevoke,
        notifyOnExpiry,
        notifyOnPayment,
      });
    },
    onSuccess: async () => {
      await refreshMe();
      pushToast({ title: 'Profile saved to PostgreSQL', variant: 'success' });
    },
    onError: (err) => {
      pushToast({ title: 'Save failed', message: extractErrorMessage(err), variant: 'error' });
    },
  });

  return (
    <div className="max-w-2xl space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-ink-900">User Profile</h1>
        <p className="text-sm text-ink-500 mt-0.5">
          Manage your identity, avatar badge, and persistent notification preferences.
        </p>
      </div>

      <form
        onSubmit={(e) => {
          e.preventDefault();
          saveMutation.mutate();
        }}
        className="vault-card p-6 space-y-5"
      >
        <div className="flex items-center gap-4">
          <span
            className="w-14 h-14 rounded-full text-white font-bold text-lg flex items-center justify-center"
            style={{ backgroundColor: avatarColor }}
          >
            {(name || 'U')
              .split(' ')
              .map((p) => p[0])
              .join('')
              .slice(0, 2)
              .toUpperCase()}
          </span>
          <div>
            <p className="text-sm font-semibold text-ink-900">{user?.email}</p>
            <div className="flex items-center gap-2 mt-1">
              <User className="w-3.5 h-3.5 text-ink-500" />
              <span className="text-xs text-ink-500">Role: {user?.role}</span>
            </div>
          </div>
        </div>

        <Input label="Display Name" value={name} onChange={(e) => setName(e.target.value)} required />

        <div>
          <span className="block text-sm font-medium text-ink-900 mb-2">Avatar Color</span>
          <div className="flex gap-2.5">
            {AVATAR_COLORS.map((color) => (
              <button
                key={color}
                type="button"
                aria-label={`Select color ${color}`}
                onClick={() => setAvatarColor(color)}
                className={`w-8 h-8 rounded-full cursor-pointer border-2 ${
                  avatarColor === color ? 'border-accent-400 scale-110' : 'border-transparent'
                }`}
                style={{ backgroundColor: color }}
              />
            ))}
          </div>
        </div>

        <div className="space-y-2.5 pt-2 border-t border-line">
          <h2 className="text-sm font-semibold text-ink-900">Notification Preferences</h2>
          {[
            { label: 'Notify when a document is shared with me', checked: notifyOnShare, set: setNotifyOnShare },
            { label: 'Notify when document access is revoked', checked: notifyOnRevoke, set: setNotifyOnRevoke },
            { label: 'Notify on upcoming share expirations', checked: notifyOnExpiry, set: setNotifyOnExpiry },
            { label: 'Notify on payment & subscription events', checked: notifyOnPayment, set: setNotifyOnPayment },
          ].map((item) => (
            <label key={item.label} className="flex items-center gap-2.5 text-sm text-ink-900 cursor-pointer">
              <input
                type="checkbox"
                checked={item.checked}
                onChange={(e) => item.set(e.target.checked)}
                className="w-4 h-4 accent-primary-600 rounded"
              />
              <span>{item.label}</span>
            </label>
          ))}
        </div>

        <div className="flex justify-end">
          <Button type="submit" variant="primary" loading={saveMutation.isPending}>
            Save Preferences
          </Button>
        </div>
      </form>
    </div>
  );
}

interface SessionRow {
  id: string;
  deviceLabel: string;
  ipAddress: string | null;
  lastActiveAt: string;
  idleExpiresAt: string;
  isCurrent: boolean;
}

export function SecuritySettingsPage() {
  const { refreshMe } = useAuth();
  const { pushToast } = useToast();
  const queryClient = useQueryClient();

  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [revokeId, setRevokeId] = useState<string | null>(null);

  const sessionsQuery = useQuery({
    queryKey: ['sessions'],
    queryFn: async () => {
      const res = await api.get('/api/sessions');
      return res.data.sessions as SessionRow[];
    },
  });

  const pwMutation = useMutation({
    mutationFn: async () => {
      const res = await api.post('/api/profile/password', { currentPassword, newPassword });
      return res.data as { csrfToken: string };
    },
    onSuccess: async (data) => {
      setCsrfToken(data.csrfToken);
      setCurrentPassword('');
      setNewPassword('');
      await refreshMe();
      queryClient.invalidateQueries({ queryKey: ['sessions'] });
      pushToast({
        title: 'Password updated',
        message: 'All previous sessions were revoked and your current session was rotated.',
        variant: 'success',
      });
    },
    onError: (err) => {
      pushToast({ title: 'Password change failed', message: extractErrorMessage(err), variant: 'error' });
    },
  });

  const revokeSessionMutation = useMutation({
    mutationFn: async (sessionId: string) => {
      await api.delete(`/api/sessions/${sessionId}`);
    },
    onSuccess: async () => {
      setRevokeId(null);
      await refreshMe();
      queryClient.invalidateQueries({ queryKey: ['sessions'] });
      pushToast({ title: 'Session revoked', variant: 'success' });
    },
  });

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-ink-900">Security Settings</h1>
        <p className="text-sm text-ink-500 mt-0.5">
          Manage your password and active server-side PostgreSQL sessions.
        </p>
      </div>

      {/* Change Password */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          pwMutation.mutate();
        }}
        className="vault-card p-6 max-w-xl space-y-4"
      >
        <h2 className="text-base font-semibold text-ink-900 flex items-center gap-2">
          <KeyRound className="w-4 h-4 text-primary-600" />
          Change Password
        </h2>
        <p className="text-xs text-ink-500">
          Changing your password immediately invalidates all other active sessions.
        </p>
        <Input
          label="Current Password"
          type="password"
          value={currentPassword}
          onChange={(e) => setCurrentPassword(e.target.value)}
          required
        />
        <Input
          label="New Password"
          type="password"
          value={newPassword}
          onChange={(e) => setNewPassword(e.target.value)}
          hint="Minimum 8 characters with uppercase, lowercase, and a number."
          required
        />
        <Button type="submit" variant="primary" loading={pwMutation.isPending}>
          Update Password
        </Button>
      </form>

      {/* Active Sessions */}
      <div className="space-y-3">
        <h2 className="text-base font-semibold text-ink-900 flex items-center gap-2">
          <Laptop className="w-4 h-4 text-primary-600" />
          Active Sessions
        </h2>

        {sessionsQuery.isLoading ? (
          <Skeleton className="h-40" />
        ) : sessionsQuery.isError ? (
          <ErrorState
            message={extractErrorMessage(sessionsQuery.error)}
            onRetry={() => sessionsQuery.refetch()}
          />
        ) : (
          <DataTable
            rows={sessionsQuery.data || []}
            keyExtractor={(s) => s.id}
            columns={[
              {
                key: 'device',
                header: 'Device',
                render: (s) => (
                  <div className="flex items-center gap-2">
                    <span className="font-medium">{s.deviceLabel}</span>
                    {s.isCurrent && (
                      <span className="px-2 py-0.5 rounded-full text-[11px] font-bold bg-accent-400 text-primary-900">
                        Current
                      </span>
                    )}
                  </div>
                ),
              },
              {
                key: 'ip',
                header: 'IP Address',
                render: (s) => <span className="font-mono text-xs">{s.ipAddress || 'Local'}</span>,
              },
              {
                key: 'active',
                header: 'Last Active',
                render: (s) => (
                  <span className="text-xs text-ink-500">
                    {new Date(s.lastActiveAt).toLocaleString()}
                  </span>
                ),
              },
              {
                key: 'revoke',
                header: 'Action',
                className: 'text-right',
                render: (s) => (
                  <Button variant="danger" size="sm" onClick={() => setRevokeId(s.id)}>
                    Revoke
                  </Button>
                ),
              },
            ]}
          />
        )}
      </div>

      <ConfirmDialog
        open={Boolean(revokeId)}
        onClose={() => setRevokeId(null)}
        onConfirm={() => revokeId && revokeSessionMutation.mutate(revokeId)}
        loading={revokeSessionMutation.isPending}
        title="Revoke active session?"
        message="This device will be signed out immediately and must re-authenticate."
        confirmLabel="Revoke Session"
      />
    </div>
  );
}

export function AdminDashboardPage() {
  const { pushToast } = useToast();

  const overviewQuery = useQuery({
    queryKey: ['admin-overview'],
    queryFn: async () => {
      const res = await api.get('/api/admin/overview');
      return res.data as {
        stats: {
          userCount: number;
          documentCount: number;
          activeShareCount: number;
          paymentSuccessCount: number;
          totalStorageBytes: number;
        };
        chainStatus: { valid: boolean; totalEntries: number; latestHash: string };
      };
    },
  });

  const usersQuery = useQuery({
    queryKey: ['admin-users'],
    queryFn: async () => {
      const res = await api.get('/api/admin/users');
      return res.data.users as Array<{
        id: string;
        email: string;
        name: string;
        role: 'USER' | 'ADMIN';
        createdAt: string;
        _count: { ownedDocuments: number; receivedShares: number };
        subscriptions: Array<{ plan: { code: 'FREE' | 'PRO' | 'BUSINESS' } }>;
      }>;
    },
  });

  const anchorMutation = useMutation({
    mutationFn: async () => {
      const res = await api.post('/api/audit/anchor');
      return res.data.anchor as { lastSequence: number; headHash: string };
    },
    onSuccess: (a) => {
      pushToast({
        title: 'Signed anchor created',
        message: `Anchored up to sequence #${a.lastSequence}`,
        variant: 'success',
      });
    },
  });

  if (overviewQuery.isLoading || usersQuery.isLoading) {
    return <Skeleton className="h-72" />;
  }

  if (overviewQuery.isError) {
    return <ErrorState message={extractErrorMessage(overviewQuery.error, 'Admin access required')} />;
  }

  const stats = overviewQuery.data!.stats;
  const chain = overviewQuery.data!.chainStatus;

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-2xl font-bold text-ink-900">Admin Security Console</h1>
            <PermissionChip kind="ADMIN" />
          </div>
          <p className="text-sm text-ink-500 mt-0.5">
            Every admin request is permanently recorded as an ADMIN_ACCESS event in the audit log.
          </p>
        </div>
        <Button
          variant="accent"
          loading={anchorMutation.isPending}
          onClick={() => anchorMutation.mutate()}
        >
          <ShieldCheck className="w-4 h-4" />
          Create Signed Chain Anchor
        </Button>
      </div>

      <div className="grid sm:grid-cols-2 lg:grid-cols-5 gap-4">
        <div className="vault-card p-4">
          <p className="text-xs text-ink-500 font-semibold uppercase">Users</p>
          <p className="text-2xl font-bold text-ink-900 mt-1">{stats.userCount}</p>
        </div>
        <div className="vault-card p-4">
          <p className="text-xs text-ink-500 font-semibold uppercase">Documents</p>
          <p className="text-2xl font-bold text-ink-900 mt-1">{stats.documentCount}</p>
        </div>
        <div className="vault-card p-4">
          <p className="text-xs text-ink-500 font-semibold uppercase">Active Shares</p>
          <p className="text-2xl font-bold text-ink-900 mt-1">{stats.activeShareCount}</p>
        </div>
        <div className="vault-card p-4">
          <p className="text-xs text-ink-500 font-semibold uppercase">Paid Orders</p>
          <p className="text-2xl font-bold text-ink-900 mt-1">{stats.paymentSuccessCount}</p>
        </div>
        <div className="vault-card p-4">
          <p className="text-xs text-ink-500 font-semibold uppercase">Total Storage</p>
          <p className="text-2xl font-bold text-ink-900 mt-1">
            {formatBytes(stats.totalStorageBytes)}
          </p>
        </div>
      </div>

      <div className="vault-card p-4 flex items-center gap-3">
        <ShieldAlert className={`w-5 h-5 ${chain.valid ? 'text-success' : 'text-danger'}`} />
        <div className="text-sm">
          <span className="font-semibold">
            Global Audit Chain: {chain.valid ? 'VALID' : 'BROKEN'}
          </span>{' '}
          ({chain.totalEntries} entries)
        </div>
      </div>

      <DataTable
        rows={usersQuery.data || []}
        keyExtractor={(u) => u.id}
        columns={[
          {
            key: 'user',
            header: 'User',
            render: (u) => (
              <div>
                <div className="font-semibold">{u.name}</div>
                <div className="text-xs text-ink-500">{u.email}</div>
              </div>
            ),
          },
          {
            key: 'role',
            header: 'Role',
            render: (u) =>
              u.role === 'ADMIN' ? (
                <PermissionChip kind="ADMIN" />
              ) : (
                <span className="text-xs font-medium text-ink-500">USER</span>
              ),
          },
          {
            key: 'plan',
            header: 'Plan',
            render: (u) => <PlanBadge code={u.subscriptions[0]?.plan.code || 'FREE'} />,
          },
          {
            key: 'docs',
            header: 'Owned Docs',
            render: (u) => <span>{u._count.ownedDocuments}</span>,
          },
          {
            key: 'joined',
            header: 'Joined',
            render: (u) => (
              <span className="text-xs text-ink-500">
                {new Date(u.createdAt).toLocaleDateString()}
              </span>
            ),
          },
        ]}
      />
    </div>
  );
}

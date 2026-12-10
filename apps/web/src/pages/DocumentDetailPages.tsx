import { useEffect, useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Activity,
  ArrowLeft,
  Download,
  Lock,
  Share2,
  ShieldOff,
  UserPlus,
} from 'lucide-react';
import { api, extractErrorMessage, formatBytes } from '../lib/api';
import { useToast } from '../context/ToastContext';
import {
  Button,
  ConfirmDialog,
  DataTable,
  EmptyState,
  ErrorState,
  FileIcon,
  Input,
  PermissionChip,
  Select,
  Skeleton,
} from '../components/ui';

interface DocumentDetailResponse {
  document: {
    id: string;
    title: string;
    originalFilename: string;
    mimeType: string;
    fileExtension: string;
    sizeBytes: number;
    checksumSha256: string;
    createdAt: string;
    permission: 'OWNER' | 'VIEW' | 'DOWNLOAD';
    expiresAt: string | null;
    owner: { id: string; name: string; email: string; avatarColor: string };
  };
  recentAudit: Array<{
    id: string;
    sequence: number;
    action: string;
    actorEmailSnapshot: string | null;
    timestamp: string;
  }>;
}

export function DocumentPreviewPage() {
  const { id } = useParams<{ id: string }>();
  const { pushToast } = useToast();
  const [blobUrl, setBlobUrl] = useState<string | null>(null);
  const [textPreview, setTextPreview] = useState<string | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [downloading, setDownloading] = useState(false);

  const auditKey = useMemo(() => `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, [id]);

  const detailQuery = useQuery({
    queryKey: ['document', id],
    queryFn: async () => {
      const res = await api.get(`/api/documents/${id}`);
      return res.data as DocumentDetailResponse;
    },
    enabled: Boolean(id),
    retry: false,
  });

  const doc = detailQuery.data?.document;

  useEffect(() => {
    if (!doc || !id) return;
    let revoked = false;
    let createdUrl: string | null = null;

    setPreviewError(null);
    setBlobUrl(null);
    setTextPreview(null);

    const canInlinePreview =
      doc.mimeType === 'application/pdf' ||
      doc.mimeType.startsWith('image/') ||
      doc.mimeType.startsWith('text/plain');

    if (!canInlinePreview) return;

    api
      .get(`/api/documents/${id}/view`, {
        params: { auditKey },
        responseType: 'blob',
      })
      .then(async (res) => {
        if (revoked) return;
        const blob = res.data as Blob;
        if (doc.mimeType.startsWith('text/plain')) {
          setTextPreview(await blob.text());
        } else {
          createdUrl = URL.createObjectURL(blob);
          setBlobUrl(createdUrl);
        }
      })
      .catch((err) => {
        if (!revoked) {
          setPreviewError(extractErrorMessage(err, 'Unable to load preview'));
        }
      });

    return () => {
      revoked = true;
      if (createdUrl) URL.revokeObjectURL(createdUrl);
    };
  }, [doc?.id, doc?.mimeType, id, auditKey]);

  const handleDownload = async () => {
    if (!doc || !id) return;
    setDownloading(true);
    try {
      const res = await api.get(`/api/documents/${id}/download`, { responseType: 'blob' });
      const url = URL.createObjectURL(res.data as Blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = doc.originalFilename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      detailQuery.refetch();
      pushToast({ title: 'Download started', variant: 'success' });
    } catch (err) {
      pushToast({
        title: 'Download denied',
        message: extractErrorMessage(err),
        variant: 'error',
      });
    } finally {
      setDownloading(false);
    }
  };

  if (detailQuery.isLoading) {
    return (
      <div className="space-y-4">
        <Skeleton className="h-10 w-72" />
        <Skeleton className="h-[460px]" />
      </div>
    );
  }

  if (detailQuery.isError || !doc) {
    return (
      <div className="space-y-4">
        <Link to="/documents" className="inline-flex items-center gap-1.5 text-sm font-medium text-primary-600">
          <ArrowLeft className="w-4 h-4" /> Back to documents
        </Link>
        <ErrorState
          message={extractErrorMessage(
            detailQuery.error,
            'Document not found or your access has been revoked.',
          )}
        />
      </div>
    );
  }

  const canDownload = doc.permission === 'OWNER' || doc.permission === 'DOWNLOAD';

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="space-y-1">
          <Link
            to={doc.permission === 'OWNER' ? '/documents' : '/shared'}
            className="inline-flex items-center gap-1.5 text-xs font-semibold text-primary-600 hover:underline"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            {doc.permission === 'OWNER' ? 'Back to My Documents' : 'Back to Shared With Me'}
          </Link>
          <div className="flex items-center gap-3">
            <FileIcon ext={doc.fileExtension} className="w-6 h-6" />
            <h1 className="text-2xl font-bold text-ink-900">{doc.title}</h1>
            <PermissionChip kind={doc.permission} />
          </div>
        </div>

        <div className="flex items-center gap-3">
          {doc.permission === 'OWNER' && (
            <Link to={`/documents/${doc.id}/shares`}>
              <Button variant="secondary">
                <Share2 className="w-4 h-4" />
                Manage Shares
              </Button>
            </Link>
          )}
          {canDownload && (
            <Button variant="primary" onClick={handleDownload} loading={downloading}>
              <Download className="w-4 h-4" />
              Download
            </Button>
          )}
        </div>
      </div>

      <div className="grid lg:grid-cols-12 gap-6">
        {/* Preview Pane */}
        <section className="lg:col-span-8 vault-card p-4 min-h-[480px] flex flex-col">
          {previewError ? (
            <ErrorState message={previewError} />
          ) : doc.mimeType === 'application/pdf' && blobUrl ? (
            <iframe
              title={doc.title}
              src={blobUrl}
              className="w-full h-[560px] rounded-[8px] border border-line"
            />
          ) : doc.mimeType.startsWith('image/') && blobUrl ? (
            <div className="flex-1 flex items-center justify-center bg-bg rounded-[8px] p-4">
              <img
                src={blobUrl}
                alt={doc.title}
                className="max-h-[540px] max-w-full rounded-[8px] object-contain"
              />
            </div>
          ) : doc.mimeType.startsWith('text/plain') && textPreview !== null ? (
            <pre className="p-4 bg-bg rounded-[8px] border border-line text-sm text-ink-900 whitespace-pre-wrap overflow-auto max-h-[540px]">
              {textPreview}
            </pre>
          ) : (
            <div className="flex-1 flex flex-col items-center justify-center text-center p-8">
              <FileIcon ext={doc.fileExtension} className="w-12 h-12 mb-3" />
              <p className="text-sm font-semibold text-ink-900">
                Inline browser rendering is available for PDF, PNG, JPG, and TXT files.
              </p>
              <p className="text-xs text-ink-500 mt-1 max-w-md">
                {canDownload
                  ? 'Use the Download button above to inspect this Office file securely.'
                  : 'You currently have VIEW-only permission on this document.'}
              </p>
            </div>
          )}
        </section>

        {/* Side Metadata + Activity Panel */}
        <aside className="lg:col-span-4 space-y-4">
          <div className="vault-card p-5 space-y-3">
            <h2 className="text-sm font-semibold text-ink-900 flex items-center gap-2">
              <Lock className="w-4 h-4 text-primary-600" />
              Document Security Details
            </h2>
            <dl className="space-y-2.5 text-sm">
              <div className="flex justify-between gap-2">
                <dt className="text-ink-500">Owner</dt>
                <dd className="font-medium text-right">{doc.owner.name}</dd>
              </div>
              <div className="flex justify-between gap-2">
                <dt className="text-ink-500">Your Access</dt>
                <dd>
                  <PermissionChip kind={doc.permission} />
                </dd>
              </div>
              <div className="flex justify-between gap-2">
                <dt className="text-ink-500">Size</dt>
                <dd className="font-medium">{formatBytes(doc.sizeBytes)}</dd>
              </div>
              <div className="flex justify-between gap-2">
                <dt className="text-ink-500">Uploaded</dt>
                <dd className="text-xs text-ink-900">{new Date(doc.createdAt).toLocaleString()}</dd>
              </div>
              {doc.expiresAt && (
                <div className="flex justify-between gap-2">
                  <dt className="text-ink-500">Share Expires</dt>
                  <dd className="text-xs font-semibold text-primary-700">
                    {new Date(doc.expiresAt).toLocaleString()}
                  </dd>
                </div>
              )}
              <div className="pt-2 border-t border-line">
                <dt className="text-xs text-ink-500 mb-1">SHA-256 Checksum</dt>
                <dd className="text-[11px] font-mono bg-bg p-2 rounded border border-line break-all">
                  {doc.checksumSha256}
                </dd>
              </div>
            </dl>
          </div>

          <div className="vault-card p-5 space-y-3">
            <h2 className="text-sm font-semibold text-ink-900 flex items-center gap-2">
              <Activity className="w-4 h-4 text-primary-600" />
              Document Activity
            </h2>
            {(detailQuery.data?.recentAudit || []).length === 0 ? (
              <p className="text-xs text-ink-500">No events recorded yet.</p>
            ) : (
              <ul className="space-y-2.5">
                {(detailQuery.data?.recentAudit || []).map((ev) => (
                  <li key={ev.id} className="text-xs border-b border-line pb-2 last:border-0">
                    <div className="flex items-center justify-between">
                      <span className="font-semibold text-primary-700">{ev.action}</span>
                      <span className="text-ink-500">
                        {new Date(ev.timestamp).toLocaleTimeString()}
                      </span>
                    </div>
                    <p className="text-ink-500 truncate mt-0.5">{ev.actorEmailSnapshot || 'System'}</p>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </aside>
      </div>
    </div>
  );
}

interface ShareRow {
  id: string;
  documentId: string;
  recipientId: string;
  permission: 'VIEW' | 'DOWNLOAD';
  status: 'ACTIVE' | 'REVOKED';
  expiresAt: string | null;
  revokedAt: string | null;
  updatedAt: string;
  document?: { id: string; title: string; fileExtension: string; sizeBytes: number };
  recipient: { id: string; name: string; email: string; avatarColor: string };
}

export function ShareManagementPage() {
  const { id: routeDocId } = useParams<{ id: string }>();
  const queryClient = useQueryClient();
  const { pushToast } = useToast();

  const [selectedDocId, setSelectedDocId] = useState<string>(routeDocId || '');
  const [recipientEmail, setRecipientEmail] = useState('');
  const [permission, setPermission] = useState<'VIEW' | 'DOWNLOAD'>('VIEW');
  const [expiresAt, setExpiresAt] = useState('');
  const [revokeTarget, setRevokeTarget] = useState<ShareRow | null>(null);

  const ownedQuery = useQuery({
    queryKey: ['owned-documents', 'all'],
    queryFn: async () => {
      const res = await api.get('/api/documents/owned');
      return res.data.documents as Array<{ id: string; title: string }>;
    },
  });

  const activeDocId = routeDocId || selectedDocId || ownedQuery.data?.[0]?.id || '';

  const sharesQuery = useQuery({
    queryKey: routeDocId ? ['doc-shares', routeDocId] : ['outgoing-shares'],
    queryFn: async () => {
      if (routeDocId) {
        const res = await api.get(`/api/documents/${routeDocId}/shares`);
        return res.data.shares as ShareRow[];
      }
      const res = await api.get('/api/shares/outgoing');
      return res.data.shares as ShareRow[];
    },
  });

  const userSearchQuery = useQuery({
    queryKey: ['user-search', recipientEmail],
    queryFn: async () => {
      const res = await api.get('/api/users/search', { params: { q: recipientEmail } });
      return res.data.users as Array<{ id: string; email: string; name: string }>;
    },
    enabled: recipientEmail.trim().length >= 2,
  });

  const grantShareMutation = useMutation({
    mutationFn: async () => {
      if (!activeDocId) throw new Error('Select a document first');
      await api.post(`/api/documents/${activeDocId}/share`, {
        recipientEmail: recipientEmail.trim(),
        permission,
        expiresAt: expiresAt ? new Date(expiresAt).toISOString() : null,
      });
    },
    onSuccess: () => {
      setRecipientEmail('');
      setExpiresAt('');
      queryClient.invalidateQueries({ queryKey: ['doc-shares'] });
      queryClient.invalidateQueries({ queryKey: ['outgoing-shares'] });
      queryClient.invalidateQueries({ queryKey: ['owned-documents'] });
      queryClient.invalidateQueries({ queryKey: ['dashboard'] });
      pushToast({ title: 'Permission saved & audited', variant: 'success' });
    },
    onError: (err) => {
      pushToast({ title: 'Share failed', message: extractErrorMessage(err), variant: 'error' });
    },
  });

  const togglePermMutation = useMutation({
    mutationFn: async (row: ShareRow) => {
      const nextPerm = row.permission === 'VIEW' ? 'DOWNLOAD' : 'VIEW';
      await api.post(`/api/documents/${row.documentId}/share`, {
        recipientEmail: row.recipient.email,
        permission: nextPerm,
        expiresAt: row.expiresAt,
      });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['doc-shares'] });
      queryClient.invalidateQueries({ queryKey: ['outgoing-shares'] });
      pushToast({ title: 'Permission updated', variant: 'success' });
    },
    onError: (err) => {
      pushToast({ title: 'Update failed', message: extractErrorMessage(err), variant: 'error' });
    },
  });

  const revokeMutation = useMutation({
    mutationFn: async (row: ShareRow) => {
      await api.delete(`/api/documents/${row.documentId}/share/${row.recipient.id}`);
    },
    onSuccess: () => {
      setRevokeTarget(null);
      queryClient.invalidateQueries({ queryKey: ['doc-shares'] });
      queryClient.invalidateQueries({ queryKey: ['outgoing-shares'] });
      queryClient.invalidateQueries({ queryKey: ['owned-documents'] });
      queryClient.invalidateQueries({ queryKey: ['dashboard'] });
      pushToast({
        title: 'Access revoked immediately',
        message: 'Recipient was notified and subsequent access attempts are blocked.',
        variant: 'success',
      });
    },
    onError: (err) => {
      pushToast({ title: 'Revoke failed', message: extractErrorMessage(err), variant: 'error' });
    },
  });

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-ink-900">Share Management</h1>
          <p className="text-sm text-ink-500 mt-0.5">
            Grant VIEW or DOWNLOAD permissions to registered users and revoke access instantly.
          </p>
        </div>
        {routeDocId && (
          <Link to={`/documents/${routeDocId}`}>
            <Button variant="secondary">Back to Document</Button>
          </Link>
        )}
      </div>

      {/* Share Grant Form */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          grantShareMutation.mutate();
        }}
        className="vault-card p-6 space-y-4"
      >
        <h2 className="text-base font-semibold text-ink-900 flex items-center gap-2">
          <UserPlus className="w-4 h-4 text-primary-600" />
          Grant or Update Permission
        </h2>

        <div className="grid md:grid-cols-2 lg:grid-cols-4 gap-4">
          {!routeDocId && (
            <Select
              label="Document"
              value={activeDocId}
              onChange={(e) => setSelectedDocId(e.target.value)}
            >
              {(ownedQuery.data || []).length === 0 ? (
                <option value="">No uploaded documents</option>
              ) : (
                (ownedQuery.data || []).map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.title}
                  </option>
                ))
              )}
            </Select>
          )}

          <div className="relative">
            <Input
              label="Recipient Email"
              type="email"
              placeholder="colleague@company.com"
              value={recipientEmail}
              onChange={(e) => setRecipientEmail(e.target.value)}
              required
            />
            {(userSearchQuery.data || []).length > 0 && recipientEmail.length >= 2 && (
              <ul className="absolute z-20 mt-1 w-full vault-card bg-white divide-y divide-line max-h-40 overflow-y-auto">
                {userSearchQuery.data!.map((u) => (
                  <li key={u.id}>
                    <button
                      type="button"
                      onClick={() => setRecipientEmail(u.email)}
                      className="w-full text-left px-3 py-2 text-xs hover:bg-primary-50 cursor-pointer"
                    >
                      <span className="font-semibold text-ink-900 block">{u.name}</span>
                      <span className="text-ink-500">{u.email}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <Select
            label="Permission Level"
            value={permission}
            onChange={(e) => setPermission(e.target.value as 'VIEW' | 'DOWNLOAD')}
          >
            <option value="VIEW">VIEW (Preview only, no download)</option>
            <option value="DOWNLOAD">DOWNLOAD (Preview & download)</option>
          </Select>

          <Input
            label="Expiry (optional)"
            type="datetime-local"
            value={expiresAt}
            onChange={(e) => setExpiresAt(e.target.value)}
          />
        </div>

        <div className="flex justify-end">
          <Button
            type="submit"
            variant="primary"
            disabled={!activeDocId || !recipientEmail.trim()}
            loading={grantShareMutation.isPending}
          >
            Grant Access
          </Button>
        </div>
      </form>

      {/* Shares List */}
      {sharesQuery.isLoading ? (
        <Skeleton className="h-48" />
      ) : sharesQuery.isError ? (
        <ErrorState
          message={extractErrorMessage(sharesQuery.error)}
          onRetry={() => sharesQuery.refetch()}
        />
      ) : (sharesQuery.data || []).length === 0 ? (
        <EmptyState
          icon={<Share2 className="w-6 h-6" />}
          title="No share records yet"
          description="Use the form above to grant VIEW or DOWNLOAD access to a registered TrustVault user."
        />
      ) : (
        <DataTable
          rows={sharesQuery.data!}
          keyExtractor={(s) => s.id}
          columns={[
            ...(!routeDocId
              ? [
                  {
                    key: 'doc',
                    header: 'Document',
                    render: (s: ShareRow) => (
                      <Link
                        to={`/documents/${s.documentId}`}
                        className="font-semibold text-ink-900 hover:text-primary-600"
                      >
                        {s.document?.title || s.documentId}
                      </Link>
                    ),
                  },
                ]
              : []),
            {
              key: 'recipient',
              header: 'Recipient',
              render: (s) => (
                <div>
                  <div className="font-medium text-ink-900">{s.recipient.name}</div>
                  <div className="text-xs text-ink-500">{s.recipient.email}</div>
                </div>
              ),
            },
            {
              key: 'status',
              header: 'Status & Permission',
              render: (s) =>
                s.status === 'REVOKED' ? (
                  <PermissionChip kind="REVOKED" />
                ) : (
                  <PermissionChip kind={s.permission} />
                ),
            },
            {
              key: 'expires',
              header: 'Expiry',
              render: (s) => (
                <span className="text-xs text-ink-500">
                  {s.expiresAt ? new Date(s.expiresAt).toLocaleString() : 'No expiry'}
                </span>
              ),
            },
            {
              key: 'actions',
              header: 'Controls',
              className: 'text-right',
              render: (s) =>
                s.status === 'ACTIVE' ? (
                  <div className="flex items-center justify-end gap-2">
                    <Button
                      variant="secondary"
                      size="sm"
                      loading={togglePermMutation.isPending}
                      onClick={() => togglePermMutation.mutate(s)}
                    >
                      Switch to {s.permission === 'VIEW' ? 'DOWNLOAD' : 'VIEW'}
                    </Button>
                    <Button
                      variant="danger"
                      size="sm"
                      onClick={() => setRevokeTarget(s)}
                    >
                      <ShieldOff className="w-3.5 h-3.5" />
                      Revoke
                    </Button>
                  </div>
                ) : (
                  <span className="text-xs text-ink-500">
                    Revoked {s.revokedAt ? new Date(s.revokedAt).toLocaleDateString() : ''}
                  </span>
                ),
            },
          ]}
        />
      )}

      <ConfirmDialog
        open={Boolean(revokeTarget)}
        onClose={() => setRevokeTarget(null)}
        onConfirm={() => revokeTarget && revokeMutation.mutate(revokeTarget)}
        loading={revokeMutation.isPending}
        title="Revoke document access?"
        message={`Immediately revoke ${revokeTarget?.recipient.email}'s access? All new requests will be denied immediately, though bytes already downloaded to their device cannot be recalled.`}
        confirmLabel="Revoke Access"
      />
    </div>
  );
}

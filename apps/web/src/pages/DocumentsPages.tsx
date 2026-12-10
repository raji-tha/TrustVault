import React, { useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  FileText,
  Grid,
  List,
  Share2,
  Trash2,
  Upload as UploadIcon,
  Users,
} from 'lucide-react';
import { api, extractErrorMessage, formatBytes } from '../lib/api';
import { useAuth } from '../context/AuthContext';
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
  ProgressBar,
  Select,
  Skeleton,
} from '../components/ui';

interface OwnedDoc {
  id: string;
  title: string;
  originalFilename: string;
  mimeType: string;
  fileExtension: string;
  sizeBytes: number;
  checksumSha256: string;
  activeShareCount: number;
  createdAt: string;
}

export function MyDocumentsPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const [q, setQ] = useState(searchParams.get('q') || '');
  const [typeFilter, setTypeFilter] = useState('all');
  const [sort, setSort] = useState('newest');
  const [viewMode, setViewMode] = useState<'list' | 'grid'>('list');
  const [deleteTarget, setDeleteTarget] = useState<OwnedDoc | null>(null);
  const queryClient = useQueryClient();
  const { pushToast } = useToast();
  const { refreshMe } = useAuth();

  const docsQuery = useQuery({
    queryKey: ['owned-documents', q, typeFilter, sort],
    queryFn: async () => {
      const res = await api.get('/api/documents/owned', {
        params: { q: q || undefined, type: typeFilter, sort },
      });
      return res.data.documents as OwnedDoc[];
    },
  });

  const deleteMutation = useMutation({
    mutationFn: async (docId: string) => {
      await api.delete(`/api/documents/${docId}`);
    },
    onSuccess: async () => {
      setDeleteTarget(null);
      await refreshMe();
      queryClient.invalidateQueries({ queryKey: ['owned-documents'] });
      queryClient.invalidateQueries({ queryKey: ['dashboard'] });
      pushToast({ title: 'Document deleted permanently', variant: 'success' });
    },
    onError: (err) => {
      pushToast({
        title: 'Delete failed',
        message: extractErrorMessage(err),
        variant: 'error',
      });
    },
  });

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-ink-900">My Documents</h1>
          <p className="text-sm text-ink-500 mt-0.5">
            Confidential files owned by you. Private by default until explicitly shared.
          </p>
        </div>
        <Link to="/upload">
          <Button variant="primary">
            <UploadIcon className="w-4 h-4" />
            Upload Document
          </Button>
        </Link>
      </div>

      {/* Filters & View Toggle */}
      <div className="vault-card p-4 flex flex-col md:flex-row md:items-end justify-between gap-3">
        <div className="grid sm:grid-cols-3 gap-3 flex-1">
          <Input
            label="Search title"
            placeholder="Filter documents..."
            value={q}
            onChange={(e) => {
              setQ(e.target.value);
              if (e.target.value) setSearchParams({ q: e.target.value });
              else setSearchParams({});
            }}
          />
          <Select label="File Type" value={typeFilter} onChange={(e) => setTypeFilter(e.target.value)}>
            <option value="all">All types</option>
            <option value="pdf">PDF</option>
            <option value="image">Images (PNG, JPG)</option>
            <option value="office">Office (DOCX, XLSX)</option>
            <option value="text">Text (TXT)</option>
          </Select>
          <Select label="Sort by" value={sort} onChange={(e) => setSort(e.target.value)}>
            <option value="newest">Newest first</option>
            <option value="oldest">Oldest first</option>
            <option value="name">Title (A–Z)</option>
            <option value="size">Largest first</option>
          </Select>
        </div>

        <div className="flex items-center gap-1 border border-line rounded-[8px] p-1 bg-bg self-start md:self-auto">
          <button
            type="button"
            aria-label="List view"
            onClick={() => setViewMode('list')}
            className={`p-1.5 rounded-[6px] cursor-pointer ${
              viewMode === 'list' ? 'bg-primary-600 text-white' : 'text-ink-500 hover:text-ink-900'
            }`}
          >
            <List className="w-4 h-4" />
          </button>
          <button
            type="button"
            aria-label="Grid view"
            onClick={() => setViewMode('grid')}
            className={`p-1.5 rounded-[6px] cursor-pointer ${
              viewMode === 'grid' ? 'bg-primary-600 text-white' : 'text-ink-500 hover:text-ink-900'
            }`}
          >
            <Grid className="w-4 h-4" />
          </button>
        </div>
      </div>

      {docsQuery.isLoading ? (
        <div className="space-y-3">
          <Skeleton className="h-14" />
          <Skeleton className="h-14" />
          <Skeleton className="h-14" />
        </div>
      ) : docsQuery.isError ? (
        <ErrorState
          message={extractErrorMessage(docsQuery.error)}
          onRetry={() => docsQuery.refetch()}
        />
      ) : (docsQuery.data || []).length === 0 ? (
        <EmptyState
          icon={<FileText className="w-6 h-6" />}
          title="No documents in your vault"
          description="Upload a PDF, image, Office document, or text file to store it privately and share it with granular controls."
          action={
            <Link to="/upload">
              <Button variant="primary">Upload First Document</Button>
            </Link>
          }
        />
      ) : viewMode === 'list' ? (
        <DataTable
          rows={docsQuery.data!}
          keyExtractor={(d) => d.id}
          columns={[
            {
              key: 'title',
              header: 'Document',
              render: (d) => (
                <Link
                  to={`/documents/${d.id}`}
                  className="flex items-center gap-3 font-semibold text-ink-900 hover:text-primary-600"
                >
                  <FileIcon ext={d.fileExtension} />
                  <div>
                    <div>{d.title}</div>
                    <div className="text-xs font-normal text-ink-500">{d.originalFilename}</div>
                  </div>
                </Link>
              ),
            },
            {
              key: 'size',
              header: 'Size',
              render: (d) => <span className="text-ink-500">{formatBytes(d.sizeBytes)}</span>,
            },
            {
              key: 'shares',
              header: 'Sharing',
              render: (d) => (
                <div className="flex items-center gap-2">
                  <PermissionChip kind="OWNER" />
                  <span className="text-xs text-ink-500">{d.activeShareCount} active</span>
                </div>
              ),
            },
            {
              key: 'created',
              header: 'Uploaded',
              render: (d) => (
                <span className="text-xs text-ink-500">
                  {new Date(d.createdAt).toLocaleDateString()}
                </span>
              ),
            },
            {
              key: 'actions',
              header: 'Actions',
              className: 'text-right',
              render: (d) => (
                <div className="flex items-center justify-end gap-2">
                  <Link to={`/documents/${d.id}/shares`}>
                    <Button variant="secondary" size="sm">
                      <Share2 className="w-3.5 h-3.5" />
                      Share
                    </Button>
                  </Link>
                  <Button
                    variant="ghost"
                    size="sm"
                    aria-label={`Delete ${d.title}`}
                    className="text-danger hover:bg-red-50"
                    onClick={() => setDeleteTarget(d)}
                  >
                    <Trash2 className="w-4 h-4" />
                  </Button>
                </div>
              ),
            },
          ]}
        />
      ) : (
        <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-4">
          {docsQuery.data!.map((d) => (
            <div key={d.id} className="vault-card p-5 flex flex-col justify-between gap-4">
              <div className="space-y-2">
                <div className="flex items-start justify-between gap-2">
                  <div className="p-2.5 rounded-[8px] bg-primary-50">
                    <FileIcon ext={d.fileExtension} className="w-6 h-6" />
                  </div>
                  <PermissionChip kind="OWNER" />
                </div>
                <Link
                  to={`/documents/${d.id}`}
                  className="block font-semibold text-ink-900 hover:text-primary-600 truncate"
                >
                  {d.title}
                </Link>
                <p className="text-xs text-ink-500">
                  {formatBytes(d.sizeBytes)} • {d.activeShareCount} active share(s)
                </p>
              </div>
              <div className="flex items-center justify-between pt-3 border-t border-line">
                <Link to={`/documents/${d.id}/shares`}>
                  <Button variant="secondary" size="sm">
                    Manage Shares
                  </Button>
                </Link>
                <Button
                  variant="ghost"
                  size="sm"
                  aria-label={`Delete ${d.title}`}
                  className="text-danger hover:bg-red-50"
                  onClick={() => setDeleteTarget(d)}
                >
                  <Trash2 className="w-4 h-4" />
                </Button>
              </div>
            </div>
          ))}
        </div>
      )}

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        onClose={() => setDeleteTarget(null)}
        onConfirm={() => deleteTarget && deleteMutation.mutate(deleteTarget.id)}
        loading={deleteMutation.isPending}
        title="Delete document permanently?"
        message={`Deleting "${deleteTarget?.title}" immediately revokes all shares and removes the private stored file. Historical audit logs remain intact for compliance.`}
        confirmLabel="Delete Document"
      />
    </div>
  );
}

interface SharedDoc {
  id: string;
  title: string;
  originalFilename: string;
  fileExtension: string;
  sizeBytes: number;
  permission: 'VIEW' | 'DOWNLOAD';
  sharedAt: string;
  expiresAt: string | null;
  owner: { name: string; email: string };
}

export function SharedWithMePage() {
  const [q, setQ] = useState('');
  const query = useQuery({
    queryKey: ['shared-documents', q],
    queryFn: async () => {
      const res = await api.get('/api/documents/shared', {
        params: { q: q || undefined },
      });
      return res.data.documents as SharedDoc[];
    },
  });

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-ink-900">Shared With Me</h1>
        <p className="text-sm text-ink-500 mt-0.5">
          Documents where you currently hold an active, unrevoked permission.
        </p>
      </div>

      <div className="vault-card p-4 max-w-md">
        <Input
          label="Search shared documents"
          placeholder="Search by title..."
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
      </div>

      {query.isLoading ? (
        <div className="space-y-3">
          <Skeleton className="h-14" />
          <Skeleton className="h-14" />
        </div>
      ) : query.isError ? (
        <ErrorState message={extractErrorMessage(query.error)} onRetry={() => query.refetch()} />
      ) : (query.data || []).length === 0 ? (
        <EmptyState
          icon={<Users className="w-6 h-6" />}
          title="No shared documents available"
          description="When another TrustVault member grants you VIEW or DOWNLOAD access, it will appear here in real time."
        />
      ) : (
        <DataTable
          rows={query.data!}
          keyExtractor={(d) => d.id}
          columns={[
            {
              key: 'title',
              header: 'Document',
              render: (d) => (
                <Link
                  to={`/documents/${d.id}`}
                  className="flex items-center gap-3 font-semibold text-ink-900 hover:text-primary-600"
                >
                  <FileIcon ext={d.fileExtension} />
                  <div>
                    <div>{d.title}</div>
                    <div className="text-xs font-normal text-ink-500">{formatBytes(d.sizeBytes)}</div>
                  </div>
                </Link>
              ),
            },
            {
              key: 'owner',
              header: 'Owner',
              render: (d) => (
                <div>
                  <div className="text-sm font-medium">{d.owner.name}</div>
                  <div className="text-xs text-ink-500">{d.owner.email}</div>
                </div>
              ),
            },
            {
              key: 'permission',
              header: 'Permission',
              render: (d) => <PermissionChip kind={d.permission} />,
            },
            {
              key: 'expiry',
              header: 'Expires',
              render: (d) => (
                <span className="text-xs text-ink-500">
                  {d.expiresAt ? new Date(d.expiresAt).toLocaleDateString() : 'Never'}
                </span>
              ),
            },
            {
              key: 'open',
              header: 'Action',
              className: 'text-right',
              render: (d) => (
                <Link to={`/documents/${d.id}`}>
                  <Button variant="primary" size="sm">
                    Open Preview
                  </Button>
                </Link>
              ),
            },
          ]}
        />
      )}
    </div>
  );
}

export function UploadDocumentPage() {
  const { entitlements, refreshMe } = useAuth();
  const { pushToast } = useToast();
  const queryClient = useQueryClient();
  const navigate = useNavigate();

  const [file, setFile] = useState<File | null>(null);
  const [title, setTitle] = useState('');
  const [dragActive, setDragActive] = useState(false);
  const [progress, setProgress] = useState(0);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const uploadMutation = useMutation({
    mutationFn: async () => {
      if (!file) throw new Error('Select a file first');
      const formData = new FormData();
      formData.append('file', file);
      if (title.trim()) formData.append('title', title.trim());

      const res = await api.post('/api/documents', formData, {
        headers: { 'Content-Type': 'multipart/form-data' },
        onUploadProgress: (evt) => {
          if (evt.total) setProgress(Math.round((evt.loaded / evt.total) * 100));
        },
      });
      return res.data.document as { id: string; title: string };
    },
    onSuccess: async (doc) => {
      await refreshMe();
      queryClient.invalidateQueries({ queryKey: ['owned-documents'] });
      queryClient.invalidateQueries({ queryKey: ['dashboard'] });
      pushToast({
        title: 'Uploaded privately',
        message: `"${doc.title}" is now encrypted in private object storage and audited.`,
        variant: 'success',
      });
      navigate(`/documents/${doc.id}`);
    },
    onError: (err) => {
      setProgress(0);
      setErrorMsg(extractErrorMessage(err, 'Upload failed'));
    },
  });

  const handleFilePick = (picked: File | undefined) => {
    setErrorMsg(null);
    if (!picked) return;
    setFile(picked);
    if (!title) setTitle(picked.name);
  };

  return (
    <div className="max-w-2xl mx-auto space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-ink-900">Upload Confidential Document</h1>
        <p className="text-sm text-ink-500 mt-0.5">
          Server verifies magic bytes, size limits, and storage quota before storing under a random
          private key.
        </p>
      </div>

      {entitlements && (
        <div className="vault-card p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex-1">
            <ProgressBar
              percent={entitlements.storagePercent}
              label={`Vault Storage: ${formatBytes(entitlements.storageUsedBytes)} / ${formatBytes(
                entitlements.plan.maxStorageBytes,
              )} (${entitlements.plan.name})`}
            />
          </div>
          <span className="text-xs font-medium text-ink-500 shrink-0">
            Max {formatBytes(entitlements.plan.maxFileSizeBytes)} / file
          </span>
        </div>
      )}

      <form
        onSubmit={(e) => {
          e.preventDefault();
          uploadMutation.mutate();
        }}
        className="vault-card p-6 space-y-5"
      >
        {errorMsg && (
          <div role="alert" className="p-3 rounded-[8px] bg-red-50 border border-red-200 text-sm text-danger">
            {errorMsg}
          </div>
        )}

        <label
          htmlFor="vault-file-input"
          onDragOver={(e) => {
            e.preventDefault();
            setDragActive(true);
          }}
          onDragLeave={() => setDragActive(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragActive(false);
            handleFilePick(e.dataTransfer.files?.[0]);
          }}
          className={`block border-2 border-dashed rounded-[12px] p-8 text-center cursor-pointer transition-colors ${
            dragActive
              ? 'border-primary-600 bg-primary-50'
              : 'border-line hover:border-primary-600 hover:bg-primary-50/40'
          }`}
        >
          <input
            id="vault-file-input"
            type="file"
            accept=".pdf,.png,.jpg,.jpeg,.docx,.xlsx,.txt"
            className="sr-only"
            onChange={(e) => handleFilePick(e.target.files?.[0])}
          />
          <div className="w-12 h-12 rounded-full bg-primary-50 text-primary-600 flex items-center justify-center mx-auto mb-3">
            <UploadIcon className="w-6 h-6" />
          </div>
          {file ? (
            <div>
              <p className="text-sm font-semibold text-ink-900">{file.name}</p>
              <p className="text-xs text-ink-500 mt-1">{formatBytes(file.size)} selected</p>
            </div>
          ) : (
            <div>
              <p className="text-sm font-semibold text-ink-900">
                Drag and drop a confidential file, or click to browse
              </p>
              <p className="text-xs text-ink-500 mt-1">
                Allowed signatures: PDF, DOCX, XLSX, PNG, JPG, TXT
              </p>
            </div>
          )}
        </label>

        <Input
          label="Document Title"
          placeholder="e.g. Q4 Security Compliance Report"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
        />

        {uploadMutation.isPending && progress > 0 && (
          <ProgressBar percent={progress} label={`Uploading & verifying (${progress}%)`} />
        )}

        <div className="flex items-center justify-end gap-3">
          <Link to="/documents">
            <Button type="button" variant="secondary">
              Cancel
            </Button>
          </Link>
          <Button
            type="submit"
            variant="primary"
            disabled={!file}
            loading={uploadMutation.isPending}
          >
            Upload to Private Vault
          </Button>
        </div>
      </form>
    </div>
  );
}

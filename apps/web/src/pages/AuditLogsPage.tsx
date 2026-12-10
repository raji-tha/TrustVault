import { useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { CheckCircle2, ShieldAlert, ShieldCheck } from 'lucide-react';
import { api, extractErrorMessage } from '../lib/api';
import {
  Button,
  DataTable,
  EmptyState,
  ErrorState,
  Input,
  Select,
  Skeleton,
} from '../components/ui';

interface AuditRow {
  id: string;
  sequence: number;
  actorEmailSnapshot: string | null;
  action: string;
  documentId: string | null;
  documentTitleSnapshot: string | null;
  timestamp: string;
  previousHash: string;
  currentHash: string;
}

interface VerifyResponse {
  valid: boolean;
  totalEntries: number;
  checkedEntries: number;
  firstBrokenIndex: number | null;
  firstBrokenSequence: number | null;
  reason: string | null;
  details: string | null;
  latestHash: string;
  latestSequence: number;
}

export function AuditLogsPage() {
  const [action, setAction] = useState('');
  const [documentId, setDocumentId] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [verifyResult, setVerifyResult] = useState<VerifyResponse | null>(null);

  const docsQuery = useQuery({
    queryKey: ['owned-documents', 'audit-filter'],
    queryFn: async () => {
      const res = await api.get('/api/documents/owned');
      return res.data.documents as Array<{ id: string; title: string }>;
    },
  });

  const logsQuery = useQuery({
    queryKey: ['audit-logs', action, documentId, from, to],
    queryFn: async () => {
      const res = await api.get('/api/audit', {
        params: {
          action: action || undefined,
          documentId: documentId || undefined,
          from: from ? new Date(from).toISOString() : undefined,
          to: to ? new Date(to).toISOString() : undefined,
          limit: 100,
        },
      });
      return res.data as { logs: AuditRow[]; total: number };
    },
  });

  const verifyMutation = useMutation({
    mutationFn: async () => {
      const res = await api.get('/api/audit/verify');
      return res.data as VerifyResponse;
    },
    onSuccess: (data) => {
      setVerifyResult(data);
    },
  });

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-ink-900">Tamper-Evident Audit Trail</h1>
          <p className="text-sm text-ink-500 mt-0.5">
            Append-only SHA-256 hash-chained log protected by restricted DB roles and triggers.
          </p>
        </div>
        <Button
          variant="accent"
          loading={verifyMutation.isPending}
          onClick={() => verifyMutation.mutate()}
        >
          <ShieldCheck className="w-4 h-4" />
          Verify Chain Integrity
        </Button>
      </div>

      {verifyResult && (
        <div
          role="status"
          className={`vault-card p-5 border-l-4 flex items-start gap-3 ${
            verifyResult.valid
              ? 'border-l-success bg-green-50/40'
              : 'border-l-danger bg-red-50/50'
          }`}
        >
          {verifyResult.valid ? (
            <CheckCircle2 className="w-6 h-6 text-success shrink-0 mt-0.5" />
          ) : (
            <ShieldAlert className="w-6 h-6 text-danger shrink-0 mt-0.5" />
          )}
          <div className="space-y-1 min-w-0">
            <h2 className="text-base font-semibold text-ink-900">
              {verifyResult.valid
                ? `PASS — ${verifyResult.checkedEntries} entries verified`
                : `FAIL — ${verifyResult.reason} detected at index ${verifyResult.firstBrokenIndex} (seq #${verifyResult.firstBrokenSequence})`}
            </h2>
            <p className="text-sm text-ink-500">{verifyResult.details}</p>
            <p className="text-xs font-mono text-ink-500 break-all">
              Head Hash (seq #{verifyResult.latestSequence}): {verifyResult.latestHash}
            </p>
          </div>
        </div>
      )}

      {/* Filters */}
      <div className="vault-card p-4 grid sm:grid-cols-2 lg:grid-cols-4 gap-3">
        <Select label="Action Type" value={action} onChange={(e) => setAction(e.target.value)}>
          <option value="">All actions</option>
          {[
            'REGISTER',
            'LOGIN',
            'LOGOUT',
            'UPLOAD',
            'SHARE',
            'REVOKE',
            'VIEW',
            'DOWNLOAD',
            'DELETE',
            'PAYMENT_INITIATED',
            'PAYMENT_SUCCESS',
            'PAYMENT_FAILED',
            'ADMIN_ACCESS',
          ].map((a) => (
            <option key={a} value={a}>
              {a}
            </option>
          ))}
        </Select>
        <Select label="Document" value={documentId} onChange={(e) => setDocumentId(e.target.value)}>
          <option value="">All documents</option>
          {(docsQuery.data || []).map((d) => (
            <option key={d.id} value={d.id}>
              {d.title}
            </option>
          ))}
        </Select>
        <Input label="From Date" type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
        <Input label="To Date" type="date" value={to} onChange={(e) => setTo(e.target.value)} />
      </div>

      {logsQuery.isLoading ? (
        <Skeleton className="h-64" />
      ) : logsQuery.isError ? (
        <ErrorState
          message={extractErrorMessage(logsQuery.error)}
          onRetry={() => logsQuery.refetch()}
        />
      ) : (logsQuery.data?.logs || []).length === 0 ? (
        <EmptyState
          icon={<ShieldCheck className="w-6 h-6" />}
          title="No matching audit entries"
          description="Try broadening your date or action filters."
        />
      ) : (
        <DataTable
          rows={logsQuery.data!.logs}
          keyExtractor={(r) => r.id}
          columns={[
            {
              key: 'seq',
              header: 'Seq',
              render: (r) => <span className="font-mono text-xs text-ink-500">#{r.sequence}</span>,
            },
            {
              key: 'action',
              header: 'Action',
              render: (r) => (
                <span className="inline-block px-2.5 py-0.5 rounded-full text-xs font-semibold bg-primary-50 text-primary-700 border border-primary-100">
                  {r.action}
                </span>
              ),
            },
            {
              key: 'actor',
              header: 'Actor',
              render: (r) => <span className="text-xs">{r.actorEmailSnapshot || 'System'}</span>,
            },
            {
              key: 'doc',
              header: 'Document',
              render: (r) => (
                <span className="text-xs text-ink-900">
                  {r.documentTitleSnapshot || '—'}
                </span>
              ),
            },
            {
              key: 'hash',
              header: 'SHA-256 Chain',
              render: (r) => (
                <span className="font-mono text-[11px] text-ink-500" title={r.currentHash}>
                  {r.currentHash.slice(0, 14)}…
                </span>
              ),
            },
            {
              key: 'time',
              header: 'Timestamp',
              render: (r) => (
                <span className="text-xs text-ink-500">
                  {new Date(r.timestamp).toLocaleString()}
                </span>
              ),
            },
          ]}
        />
      )}
    </div>
  );
}

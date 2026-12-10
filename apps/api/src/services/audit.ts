import crypto from 'node:crypto';
import type { AuditAction, AuditLog, Prisma, PrismaClient } from '@prisma/client';
import { canonicalizeJson, hmacSha256Hex, sha256Hex } from '../lib/crypto.js';
import { getEnv } from '../config/env.js';

export const GENESIS_HASH = '0'.repeat(64);
const AUDIT_ADVISORY_LOCK_KEY = 987654321;

export interface AppendAuditInput {
  actorId?: string | null;
  actorEmailSnapshot?: string | null;
  action: AuditAction;
  documentId?: string | null;
  documentTitleSnapshot?: string | null;
  metadata?: Record<string, unknown>;
  idempotencyKey?: string;
}

function buildHashPayload(params: {
  id: string;
  actorId: string | null;
  actorEmailSnapshot: string | null;
  action: AuditAction;
  documentId: string | null;
  documentTitleSnapshot: string | null;
  timestamp: Date;
  metadata: unknown;
}): string {
  return canonicalizeJson({
    action: params.action,
    actorEmailSnapshot: params.actorEmailSnapshot,
    actorId: params.actorId,
    documentId: params.documentId,
    documentTitleSnapshot: params.documentTitleSnapshot,
    id: params.id,
    metadata: params.metadata ?? {},
    timestamp: params.timestamp.toISOString(),
  });
}

export function computeAuditHash(
  previousHash: string,
  params: {
    id: string;
    actorId: string | null;
    actorEmailSnapshot: string | null;
    action: AuditAction;
    documentId: string | null;
    documentTitleSnapshot: string | null;
    timestamp: Date;
    metadata: unknown;
  },
): string {
  return sha256Hex(previousHash + buildHashPayload(params));
}

export async function appendAuditLog(
  tx: Prisma.TransactionClient,
  input: AppendAuditInput,
): Promise<AuditLog> {
  // Serialize chain appends across concurrent transactions to prevent hash forks.
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(${AUDIT_ADVISORY_LOCK_KEY})`;

  if (input.idempotencyKey) {
    const existing = await tx.auditLog.findUnique({
      where: { idempotencyKey: input.idempotencyKey },
    });
    if (existing) {
      return existing;
    }
  }

  const latest = await tx.auditLog.findFirst({
    orderBy: { sequence: 'desc' },
    select: { currentHash: true },
  });

  const previousHash = latest ? latest.currentHash : GENESIS_HASH;
  const id = crypto.randomUUID();
  // PostgreSQL TIMESTAMP(3) stores millisecond precision; keep JS Date aligned.
  const timestamp = new Date(Date.now());
  const metadata = (input.metadata ?? {}) as Prisma.InputJsonValue;

  const currentHash = computeAuditHash(previousHash, {
    id,
    actorId: input.actorId ?? null,
    actorEmailSnapshot: input.actorEmailSnapshot ?? null,
    action: input.action,
    documentId: input.documentId ?? null,
    documentTitleSnapshot: input.documentTitleSnapshot ?? null,
    timestamp,
    metadata,
  });

  return tx.auditLog.create({
    data: {
      id,
      actorId: input.actorId ?? null,
      actorEmailSnapshot: input.actorEmailSnapshot ?? null,
      action: input.action,
      documentId: input.documentId ?? null,
      documentTitleSnapshot: input.documentTitleSnapshot ?? null,
      timestamp,
      metadata,
      previousHash,
      currentHash,
      idempotencyKey: input.idempotencyKey ?? null,
    },
  });
}

export interface AuditVerificationResult {
  valid: boolean;
  totalEntries: number;
  checkedEntries: number;
  firstBrokenIndex: number | null;
  firstBrokenSequence: number | null;
  firstBrokenId: string | null;
  reason: 'MODIFIED' | 'DELETED' | 'REORDERED' | null;
  details: string | null;
  latestHash: string;
  latestSequence: number;
}

export async function verifyAuditChain(prisma: PrismaClient): Promise<AuditVerificationResult> {
  const rows = await prisma.auditLog.findMany({
    orderBy: { sequence: 'asc' },
  });

  if (rows.length === 0) {
    return {
      valid: true,
      totalEntries: 0,
      checkedEntries: 0,
      firstBrokenIndex: null,
      firstBrokenSequence: null,
      firstBrokenId: null,
      reason: null,
      details: 'Audit chain is empty.',
      latestHash: GENESIS_HASH,
      latestSequence: 0,
    };
  }

  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]!;
    const expectedPreviousHash = i === 0 ? GENESIS_HASH : rows[i - 1]!.currentHash;

    if (row.previousHash !== expectedPreviousHash) {
      const expectedSeq = i === 0 ? 1 : rows[i - 1]!.sequence + 1;
      const isGap = row.sequence !== expectedSeq;
      const reason = isGap ? 'DELETED' : 'REORDERED';
      return {
        valid: false,
        totalEntries: rows.length,
        checkedEntries: i,
        firstBrokenIndex: i,
        firstBrokenSequence: row.sequence,
        firstBrokenId: row.id,
        reason,
        details: isGap
          ? `Sequence gap or missing prior entry detected before sequence ${row.sequence}.`
          : `Chain linkage mismatch at sequence ${row.sequence} (previousHash does not match preceding entry).`,
        latestHash: rows[rows.length - 1]!.currentHash,
        latestSequence: rows[rows.length - 1]!.sequence,
      };
    }

    const expectedCurrentHash = computeAuditHash(expectedPreviousHash, {
      id: row.id,
      actorId: row.actorId,
      actorEmailSnapshot: row.actorEmailSnapshot,
      action: row.action,
      documentId: row.documentId,
      documentTitleSnapshot: row.documentTitleSnapshot,
      timestamp: row.timestamp,
      metadata: row.metadata,
    });

    if (row.currentHash !== expectedCurrentHash) {
      return {
        valid: false,
        totalEntries: rows.length,
        checkedEntries: i,
        firstBrokenIndex: i,
        firstBrokenSequence: row.sequence,
        firstBrokenId: row.id,
        reason: 'MODIFIED',
        details: `Hash mismatch at index ${i} (sequence ${row.sequence}): record fields were altered after creation.`,
        latestHash: rows[rows.length - 1]!.currentHash,
        latestSequence: rows[rows.length - 1]!.sequence,
      };
    }
  }

  const last = rows[rows.length - 1]!;
  return {
    valid: true,
    totalEntries: rows.length,
    checkedEntries: rows.length,
    firstBrokenIndex: null,
    firstBrokenSequence: null,
    firstBrokenId: null,
    reason: null,
    details: `All ${rows.length} audit entries verified with unbroken SHA-256 hash chain.`,
    latestHash: last.currentHash,
    latestSequence: last.sequence,
  };
}

export async function createSignedAnchor(prisma: PrismaClient) {
  const latest = await prisma.auditLog.findFirst({
    orderBy: { sequence: 'desc' },
  });
  const headHash = latest ? latest.currentHash : GENESIS_HASH;
  const lastSequence = latest ? latest.sequence : 0;
  const signatureHmac = hmacSha256Hex(
    getEnv().AUDIT_EXTERNAL_ANCHOR_SECRET,
    `${lastSequence}:${headHash}`,
  );
  return prisma.auditAnchor.create({
    data: {
      lastSequence,
      headHash,
      signatureHmac,
    },
  });
}

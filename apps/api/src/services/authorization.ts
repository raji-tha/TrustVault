import type { Document, DocumentShare, PrismaClient, SharePermission } from '@prisma/client';
import { forbidden, notFound } from '../lib/errors.js';

export type DocumentOperation = 'VIEW' | 'DOWNLOAD' | 'SHARE' | 'REVOKE' | 'DELETE';

export interface DocumentAuthorizationResult {
  document: Document;
  effectivePermission: 'OWNER' | SharePermission;
  share: DocumentShare | null;
}

/**
 * Centralized server-side authorization (G1, G2, G3).
 * - Checks fresh database state on every request (no cached permission decisions).
 * - Returns 404 when document does not exist, is deleted, or caller has no active relationship
 *   (to prevent revealing document existence to unauthorized callers or revoked recipients).
 * - Returns 403 when caller is an active recipient lacking the required permission level
 *   (e.g., VIEW recipient attempting DOWNLOAD, or any recipient attempting SHARE/REVOKE/DELETE).
 */
export async function authorizeDocumentAccess(
  prisma: PrismaClient,
  params: {
    documentId: string;
    actorId: string;
    operation: DocumentOperation;
  },
): Promise<DocumentAuthorizationResult> {
  const document = await prisma.document.findFirst({
    where: {
      id: params.documentId,
      deletedAt: null,
    },
  });

  if (!document) {
    throw notFound('Document not found');
  }

  if (document.ownerId === params.actorId) {
    return {
      document,
      effectivePermission: 'OWNER',
      share: null,
    };
  }

  const share = await prisma.documentShare.findUnique({
    where: {
      documentId_recipientId: {
        documentId: document.id,
        recipientId: params.actorId,
      },
    },
  });

  const now = new Date();
  const isActive =
    share !== null &&
    share.status === 'ACTIVE' &&
    (share.expiresAt === null || share.expiresAt > now);

  if (!isActive || !share) {
    // G1 + G2: Never confirm existence to unrelated or revoked/expired callers.
    throw notFound('Document not found');
  }

  if (params.operation === 'VIEW') {
    return { document, effectivePermission: share.permission, share };
  }

  if (params.operation === 'DOWNLOAD') {
    if (share.permission !== 'DOWNLOAD') {
      throw forbidden('Your VIEW permission does not allow downloading this document', 'DOWNLOAD_FORBIDDEN');
    }
    return { document, effectivePermission: share.permission, share };
  }

  // SHARE, REVOKE, DELETE are owner-only operations.
  throw forbidden('Only the document owner can perform this action', 'OWNER_ONLY');
}

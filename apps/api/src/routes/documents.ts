import { Router } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { getPrisma } from '../db/prisma.js';
import { sha256Hex } from '../lib/crypto.js';
import { badRequest, forbidden } from '../lib/errors.js';
import { detectAndValidateFileType, sanitizeDisplayFilename } from '../lib/magicBytes.js';
import { logger } from '../lib/logger.js';
import { requireAuth } from '../middleware/auth.js';
import { requireCsrf } from '../middleware/csrf.js';
import { uploadRateLimiter } from '../middleware/rateLimit.js';
import { appendAuditLog } from '../services/audit.js';
import { authorizeDocumentAccess } from '../services/authorization.js';
import { getUserEntitlements } from '../services/entitlements.js';
import { syncSystemTasksForUser } from '../services/notifications.js';
import { realtimeHub } from '../services/realtime.js';
import {
  deletePrivateObject,
  generatePrivateStorageKey,
  getPrivateObjectStream,
  putPrivateObject,
  scanBufferForMalware,
} from '../services/storage.js';

export const documentsRouter = Router();

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 55 * 1024 * 1024, // Hard ceiling; plan maxFileSizeBytes enforced below
    files: 1,
  },
});

function serializeDocument(doc: {
  id: string;
  ownerId: string;
  title: string;
  originalFilename: string;
  mimeType: string;
  fileExtension: string;
  sizeBytes: bigint;
  checksumSha256: string;
  createdAt: Date;
  updatedAt: Date;
}) {
  return {
    id: doc.id,
    ownerId: doc.ownerId,
    title: doc.title,
    originalFilename: doc.originalFilename,
    mimeType: doc.mimeType,
    fileExtension: doc.fileExtension,
    sizeBytes: Number(doc.sizeBytes),
    checksumSha256: doc.checksumSha256,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}

const UploadMetaSchema = z.object({
  title: z.string().trim().min(1).max(180).optional(),
});

documentsRouter.post(
  '/',
  requireAuth,
  requireCsrf,
  uploadRateLimiter,
  upload.single('file'),
  async (req, res, next) => {
    const prisma = getPrisma();
    const user = req.authUser!;
    let uploadedStorageKey: string | null = null;

    try {
      if (!req.file) {
        throw badRequest('Please select a file to upload', 'FILE_REQUIRED');
      }
      const file = req.file;

      const meta = UploadMetaSchema.parse(req.body ?? {});
      const entitlements = await getUserEntitlements(prisma, user.id);

      if (file.size > entitlements.plan.maxFileSizeBytes) {
        throw forbidden(
          `File exceeds your ${entitlements.plan.name} limit of ${Math.round(
            entitlements.plan.maxFileSizeBytes / (1024 * 1024),
          )} MB`,
          'FILE_SIZE_PLAN_LIMIT',
        );
      }

      if (entitlements.storageUsedBytes + file.size > entitlements.plan.maxStorageBytes) {
        throw forbidden(
          'Storage quota exceeded for your current plan. Upgrade your plan or delete unused files.',
          'STORAGE_QUOTA_EXCEEDED',
        );
      }

      const sanitizedName = sanitizeDisplayFilename(file.originalname);
      const validated = detectAndValidateFileType(
        file.buffer,
        sanitizedName,
        file.mimetype,
      );

      if (!validated) {
        throw badRequest(
          'Unsupported or invalid file signature. Only genuine PDF, DOCX, XLSX, PNG, JPG, and TXT files are permitted.',
          'INVALID_FILE_SIGNATURE',
        );
      }

      const avResult = await scanBufferForMalware(file.buffer);
      if (!avResult.clean) {
        throw badRequest(avResult.reason || 'File failed security inspection', 'MALWARE_DETECTED');
      }

      const checksumSha256 = sha256Hex(file.buffer);
      const storageKey = generatePrivateStorageKey(user.id, validated.extension);
      const title = meta.title ? sanitizeDisplayFilename(meta.title) : sanitizedName;

      // Step 1: Upload to private S3-compatible storage
      await putPrivateObject({
        key: storageKey,
        body: file.buffer,
        contentType: validated.mimeType,
      });
      uploadedStorageKey = storageKey;

      // Step 2: Persist Document + Onboarding + UPLOAD audit event in a single atomic transaction
      const document = await prisma.$transaction(async (tx) => {
        const created = await tx.document.create({
          data: {
            ownerId: user.id,
            title,
            originalFilename: sanitizedName,
            mimeType: validated.mimeType,
            fileExtension: validated.extension,
            sizeBytes: BigInt(file.size),
            storageKey,
            checksumSha256,
          },
        });

        await tx.onboardingProgress.upsert({
          where: { userId: user.id },
          update: { uploadedDocument: true },
          create: { userId: user.id, uploadedDocument: true },
        });

        await appendAuditLog(tx, {
          actorId: user.id,
          actorEmailSnapshot: user.email,
          action: 'UPLOAD',
          documentId: created.id,
          documentTitleSnapshot: created.title,
          metadata: {
            mimeType: validated.mimeType,
            sizeBytes: file.size,
            checksumSha256,
          },
        });

        return created;
      });

      const newUsed = entitlements.storageUsedBytes + file.size;
      await syncSystemTasksForUser(prisma, user.id, newUsed, entitlements.plan.maxStorageBytes);
      realtimeHub.emitToUser(user.id, 'document:uploaded', { documentId: document.id });

      res.status(201).json({
        document: serializeDocument(document),
      });
    } catch (err) {
      // Prevent orphan objects in private S3 storage if DB transaction fails.
      if (uploadedStorageKey) {
        try {
          await deletePrivateObject(uploadedStorageKey);
        } catch (cleanupErr) {
          logger.error({ cleanupErr, uploadedStorageKey }, 'Failed to clean up orphan S3 object');
        }
      }
      next(err);
    }
  },
);

documentsRouter.get('/owned', requireAuth, async (req, res, next) => {
  try {
    const prisma = getPrisma();
    const user = req.authUser!;
    const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    const type = typeof req.query.type === 'string' ? req.query.type.trim().toLowerCase() : 'all';
    const sort = typeof req.query.sort === 'string' ? req.query.sort : 'newest';

    const extFilter =
      type === 'pdf'
        ? ['pdf']
        : type === 'image'
          ? ['png', 'jpg']
          : type === 'office'
            ? ['docx', 'xlsx']
            : type === 'text'
              ? ['txt']
              : undefined;

    const orderBy =
      sort === 'oldest'
        ? ({ createdAt: 'asc' } as const)
        : sort === 'name'
          ? ({ title: 'asc' } as const)
          : sort === 'size'
            ? ({ sizeBytes: 'desc' } as const)
            : ({ createdAt: 'desc' } as const);

    const docs = await prisma.document.findMany({
      where: {
        ownerId: user.id,
        deletedAt: null,
        ...(q ? { title: { contains: q, mode: 'insensitive' } } : {}),
        ...(extFilter ? { fileExtension: { in: extFilter } } : {}),
      },
      orderBy,
      include: {
        shares: {
          where: {
            status: 'ACTIVE',
            OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }],
          },
          select: { id: true, permission: true },
        },
      },
    });

    res.json({
      documents: docs.map((d) => ({
        ...serializeDocument(d),
        activeShareCount: d.shares.length,
        permission: 'OWNER' as const,
      })),
    });
  } catch (err) {
    next(err);
  }
});

documentsRouter.get('/shared', requireAuth, async (req, res, next) => {
  try {
    const prisma = getPrisma();
    const user = req.authUser!;
    const now = new Date();
    const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';

    const shares = await prisma.documentShare.findMany({
      where: {
        recipientId: user.id,
        status: 'ACTIVE',
        OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
        document: {
          deletedAt: null,
          ...(q ? { title: { contains: q, mode: 'insensitive' } } : {}),
        },
      },
      orderBy: { updatedAt: 'desc' },
      include: {
        document: {
          include: {
            owner: {
              select: { id: true, name: true, email: true, avatarColor: true },
            },
          },
        },
      },
    });

    res.json({
      documents: shares.map((s) => ({
        ...serializeDocument(s.document),
        owner: s.document.owner,
        permission: s.permission,
        shareId: s.id,
        sharedAt: s.createdAt,
        expiresAt: s.expiresAt,
      })),
    });
  } catch (err) {
    next(err);
  }
});

documentsRouter.get('/:id', requireAuth, async (req, res, next) => {
  try {
    const prisma = getPrisma();
    const user = req.authUser!;
    const documentId = String(req.params.id);

    const authz = await authorizeDocumentAccess(prisma, {
      documentId,
      actorId: user.id,
      operation: 'VIEW',
    });

    const owner = await prisma.user.findUniqueOrThrow({
      where: { id: authz.document.ownerId },
      select: { id: true, name: true, email: true, avatarColor: true },
    });

    const recentAudit = await prisma.auditLog.findMany({
      where: {
        documentId: authz.document.id,
        ...(authz.effectivePermission === 'OWNER' ? {} : { actorId: user.id }),
      },
      orderBy: { sequence: 'desc' },
      take: 20,
      select: {
        id: true,
        sequence: true,
        action: true,
        actorEmailSnapshot: true,
        timestamp: true,
        metadata: true,
      },
    });

    const shares =
      authz.effectivePermission === 'OWNER'
        ? await prisma.documentShare.findMany({
            where: { documentId: authz.document.id },
            orderBy: { updatedAt: 'desc' },
            include: {
              recipient: {
                select: { id: true, name: true, email: true, avatarColor: true },
              },
            },
          })
        : [];

    res.json({
      document: {
        ...serializeDocument(authz.document),
        owner,
        permission: authz.effectivePermission,
        expiresAt: authz.share?.expiresAt ?? null,
      },
      shares,
      recentAudit,
    });
  } catch (err) {
    next(err);
  }
});

documentsRouter.get('/:id/view', requireAuth, async (req, res, next) => {
  try {
    const prisma = getPrisma();
    const user = req.authUser!;
    const documentId = String(req.params.id);

    const authz = await authorizeDocumentAccess(prisma, {
      documentId,
      actorId: user.id,
      operation: 'VIEW',
    });

    const { stream, contentLength } = await getPrivateObjectStream(authz.document.storageKey);

    const auditKeyParam = typeof req.query.auditKey === 'string' ? req.query.auditKey : undefined;
    const rangeHeader = req.get('range');
    const isInitialRequest = !rangeHeader || rangeHeader.startsWith('bytes=0-');

    if (isInitialRequest) {
      await prisma.$transaction(async (tx) => {
        await appendAuditLog(tx, {
          actorId: user.id,
          actorEmailSnapshot: user.email,
          action: 'VIEW',
          documentId: authz.document.id,
          documentTitleSnapshot: authz.document.title,
          metadata: { permissionUsed: authz.effectivePermission },
          idempotencyKey: auditKeyParam ? `view:${user.id}:${documentId}:${auditKeyParam}` : undefined,
        });
      });
    }

    res.setHeader('Content-Type', authz.document.mimeType);
    res.setHeader(
      'Content-Disposition',
      `inline; filename="${encodeURIComponent(authz.document.originalFilename)}"`,
    );
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'no-store, private');
    if (contentLength !== undefined) {
      res.setHeader('Content-Length', String(contentLength));
    }

    stream.on('error', (streamErr) => {
      logger.error({ streamErr, documentId }, 'Error streaming document view');
      if (!res.headersSent) {
        res.status(500).end();
      } else {
        res.destroy();
      }
    });

    stream.pipe(res);
  } catch (err) {
    next(err);
  }
});

documentsRouter.get('/:id/download', requireAuth, async (req, res, next) => {
  try {
    const prisma = getPrisma();
    const user = req.authUser!;
    const documentId = String(req.params.id);

    // Enforces DOWNLOAD permission (403 for VIEW recipients, 404 for unauthorized/revoked).
    const authz = await authorizeDocumentAccess(prisma, {
      documentId,
      actorId: user.id,
      operation: 'DOWNLOAD',
    });

    const { stream, contentLength } = await getPrivateObjectStream(authz.document.storageKey);

    await prisma.$transaction(async (tx) => {
      await appendAuditLog(tx, {
        actorId: user.id,
        actorEmailSnapshot: user.email,
        action: 'DOWNLOAD',
        documentId: authz.document.id,
        documentTitleSnapshot: authz.document.title,
        metadata: { permissionUsed: authz.effectivePermission },
      });
    });

    res.setHeader('Content-Type', authz.document.mimeType);
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${encodeURIComponent(authz.document.originalFilename)}"`,
    );
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'no-store, private');
    if (contentLength !== undefined) {
      res.setHeader('Content-Length', String(contentLength));
    }

    stream.on('error', (streamErr) => {
      logger.error({ streamErr, documentId }, 'Error streaming document download');
      if (!res.headersSent) {
        res.status(500).end();
      } else {
        res.destroy();
      }
    });

    stream.pipe(res);
  } catch (err) {
    next(err);
  }
});

documentsRouter.delete('/:id', requireAuth, requireCsrf, async (req, res, next) => {
  try {
    const prisma = getPrisma();
    const user = req.authUser!;
    const documentId = String(req.params.id);

    const authz = await authorizeDocumentAccess(prisma, {
      documentId,
      actorId: user.id,
      operation: 'DELETE',
    });

    const activeShares = await prisma.documentShare.findMany({
      where: { documentId: authz.document.id, status: 'ACTIVE' },
      select: { recipientId: true },
    });

    await prisma.$transaction(async (tx) => {
      const now = new Date();
      await tx.document.update({
        where: { id: authz.document.id },
        data: { deletedAt: now },
      });

      await tx.documentShare.updateMany({
        where: { documentId: authz.document.id, status: 'ACTIVE' },
        data: {
          status: 'REVOKED',
          revokedAt: now,
          revokedById: user.id,
        },
      });

      await appendAuditLog(tx, {
        actorId: user.id,
        actorEmailSnapshot: user.email,
        action: 'DELETE',
        documentId: authz.document.id,
        documentTitleSnapshot: authz.document.title,
        metadata: { storageKey: authz.document.storageKey },
      });
    });

    try {
      await deletePrivateObject(authz.document.storageKey);
    } catch (s3Err) {
      logger.error({ s3Err, documentId }, 'Failed to delete object from private S3 after soft delete');
    }

    for (const s of activeShares) {
      realtimeHub.emitToUser(s.recipientId, 'document:deleted', { documentId: authz.document.id });
    }

    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

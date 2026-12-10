import { Router } from 'express';
import { SharePermission } from '@prisma/client';
import { z } from 'zod';
import { getPrisma } from '../db/prisma.js';
import { badRequest, notFound } from '../lib/errors.js';
import { requireAuth } from '../middleware/auth.js';
import { requireCsrf } from '../middleware/csrf.js';
import { shareRateLimiter } from '../middleware/rateLimit.js';
import { appendAuditLog } from '../services/audit.js';
import { authorizeDocumentAccess } from '../services/authorization.js';
import { getUserEntitlements } from '../services/entitlements.js';
import {
  createNotification,
  pushNotificationRealtime,
  syncSystemTasksForUser,
} from '../services/notifications.js';
import { realtimeHub } from '../services/realtime.js';

export const sharesRouter = Router();

const CreateOrUpdateShareSchema = z.object({
  recipientEmail: z.string().trim().email('Valid recipient email is required'),
  permission: z.nativeEnum(SharePermission),
  expiresAt: z.string().datetime().nullable().optional(),
});

sharesRouter.get('/shares/outgoing', requireAuth, async (req, res, next) => {
  try {
    const prisma = getPrisma();
    const user = req.authUser!;

    const shares = await prisma.documentShare.findMany({
      where: {
        grantedById: user.id,
        document: { deletedAt: null },
      },
      orderBy: { updatedAt: 'desc' },
      include: {
        document: {
          select: { id: true, title: true, fileExtension: true, sizeBytes: true },
        },
        recipient: {
          select: { id: true, name: true, email: true, avatarColor: true },
        },
      },
    });

    res.json({
      shares: shares.map((s) => ({
        ...s,
        document: {
          ...s.document,
          sizeBytes: Number(s.document.sizeBytes),
        },
      })),
    });
  } catch (err) {
    next(err);
  }
});

sharesRouter.post(
  '/documents/:id/share',
  requireAuth,
  requireCsrf,
  shareRateLimiter,
  async (req, res, next) => {
    try {
      const prisma = getPrisma();
      const user = req.authUser!;
      const documentId = String(req.params.id);
      const parsed = CreateOrUpdateShareSchema.parse(req.body);

      const authz = await authorizeDocumentAccess(prisma, {
        documentId,
        actorId: user.id,
        operation: 'SHARE',
      });

      const recipientEmail = parsed.recipientEmail.toLowerCase();
      if (recipientEmail === user.email.toLowerCase()) {
        throw badRequest('You already own this document', 'CANNOT_SHARE_WITH_SELF');
      }

      const recipient = await prisma.user.findUnique({
        where: { email: recipientEmail },
        select: { id: true, email: true, name: true, avatarColor: true, deletedAt: true, notifyOnShare: true },
      });

      if (!recipient || recipient.deletedAt !== null) {
        throw notFound('No registered TrustVault user found with that email', 'RECIPIENT_NOT_FOUND');
      }

      let expiresAt: Date | null = null;
      if (parsed.expiresAt) {
        expiresAt = new Date(parsed.expiresAt);
        if (Number.isNaN(expiresAt.getTime()) || expiresAt <= new Date()) {
          throw badRequest('Expiry date must be in the future', 'INVALID_EXPIRY');
        }
      }

      const existing = await prisma.documentShare.findUnique({
        where: {
          documentId_recipientId: {
            documentId: authz.document.id,
            recipientId: recipient.id,
          },
        },
      });

      const result = await prisma.$transaction(async (tx) => {
        const share = await tx.documentShare.upsert({
          where: {
            documentId_recipientId: {
              documentId: authz.document.id,
              recipientId: recipient.id,
            },
          },
          update: {
            permission: parsed.permission,
            status: 'ACTIVE',
            expiresAt,
            revokedAt: null,
            revokedById: null,
            grantedById: user.id,
          },
          create: {
            documentId: authz.document.id,
            recipientId: recipient.id,
            grantedById: user.id,
            permission: parsed.permission,
            status: 'ACTIVE',
            expiresAt,
          },
          include: {
            recipient: {
              select: { id: true, name: true, email: true, avatarColor: true },
            },
          },
        });

        await tx.onboardingProgress.upsert({
          where: { userId: user.id },
          update: { sharedDocument: true },
          create: { userId: user.id, sharedDocument: true },
        });

        await appendAuditLog(tx, {
          actorId: user.id,
          actorEmailSnapshot: user.email,
          action: 'SHARE',
          documentId: authz.document.id,
          documentTitleSnapshot: authz.document.title,
          metadata: {
            recipientId: recipient.id,
            recipientEmail: recipient.email,
            permission: parsed.permission,
            previousPermission: existing?.status === 'ACTIVE' ? existing.permission : null,
            expiresAt: expiresAt ? expiresAt.toISOString() : null,
            isUpdate: Boolean(existing && existing.status === 'ACTIVE'),
          },
        });

        const notif = recipient.notifyOnShare
          ? await createNotification(tx, {
              userId: recipient.id,
              type: existing && existing.status === 'ACTIVE' ? 'SHARE_UPDATED' : 'SHARE_RECEIVED',
              title:
                existing && existing.status === 'ACTIVE'
                  ? 'Document permission updated'
                  : 'New document shared with you',
              message: `${user.name} granted you ${parsed.permission} access to "${authz.document.title}".`,
              link: `/documents/${authz.document.id}`,
            })
          : null;

        return { share, notif };
      });

      if (result.notif) {
        pushNotificationRealtime(result.notif);
      }

      realtimeHub.emitToUser(
        recipient.id,
        existing && existing.status === 'ACTIVE' ? 'share:updated' : 'share:created',
        {
          documentId: authz.document.id,
          permission: parsed.permission,
        },
      );

      if (expiresAt) {
        const entitlements = await getUserEntitlements(prisma, user.id);
        await syncSystemTasksForUser(
          prisma,
          user.id,
          entitlements.storageUsedBytes,
          entitlements.plan.maxStorageBytes,
        );
      }

      res.status(existing ? 200 : 201).json({ share: result.share });
    } catch (err) {
      next(err);
    }
  },
);

sharesRouter.get('/documents/:id/shares', requireAuth, async (req, res, next) => {
  try {
    const prisma = getPrisma();
    const user = req.authUser!;
    const documentId = String(req.params.id);

    const authz = await authorizeDocumentAccess(prisma, {
      documentId,
      actorId: user.id,
      operation: 'SHARE',
    });

    const shares = await prisma.documentShare.findMany({
      where: { documentId: authz.document.id },
      orderBy: { updatedAt: 'desc' },
      include: {
        recipient: {
          select: { id: true, name: true, email: true, avatarColor: true },
        },
      },
    });

    res.json({ shares });
  } catch (err) {
    next(err);
  }
});

sharesRouter.delete(
  '/documents/:id/share/:userId',
  requireAuth,
  requireCsrf,
  async (req, res, next) => {
    try {
      const prisma = getPrisma();
      const user = req.authUser!;
      const documentId = String(req.params.id);
      const recipientId = String(req.params.userId);

      const authz = await authorizeDocumentAccess(prisma, {
        documentId,
        actorId: user.id,
        operation: 'REVOKE',
      });

      const share = await prisma.documentShare.findUnique({
        where: {
          documentId_recipientId: {
            documentId: authz.document.id,
            recipientId,
          },
        },
        include: {
          recipient: {
            select: { id: true, email: true, name: true, notifyOnRevoke: true },
          },
        },
      });

      if (!share) {
        throw notFound('Share record not found');
      }

      if (share.status === 'REVOKED') {
        res.json({ ok: true, share });
        return;
      }

      const result = await prisma.$transaction(async (tx) => {
        const now = new Date();
        const updated = await tx.documentShare.update({
          where: { id: share.id },
          data: {
            status: 'REVOKED',
            revokedAt: now,
            revokedById: user.id,
          },
        });

        await appendAuditLog(tx, {
          actorId: user.id,
          actorEmailSnapshot: user.email,
          action: 'REVOKE',
          documentId: authz.document.id,
          documentTitleSnapshot: authz.document.title,
          metadata: {
            recipientId: share.recipient.id,
            recipientEmail: share.recipient.email,
            previousPermission: share.permission,
          },
        });

        const notif = share.recipient.notifyOnRevoke
          ? await createNotification(tx, {
              userId: share.recipient.id,
              type: 'SHARE_REVOKED',
              title: 'Document access revoked',
              message: `Your access to "${authz.document.title}" was revoked by ${user.name}.`,
              link: '/shared',
            })
          : null;

        return { updated, notif };
      });

      if (result.notif) {
        pushNotificationRealtime(result.notif);
      }

      realtimeHub.emitToUser(share.recipient.id, 'share:revoked', {
        documentId: authz.document.id,
      });

      res.json({ ok: true, share: result.updated });
    } catch (err) {
      next(err);
    }
  },
);

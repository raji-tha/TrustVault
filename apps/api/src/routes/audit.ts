import { Router } from 'express';
import { AuditAction, type Prisma } from '@prisma/client';
import { getPrisma } from '../db/prisma.js';
import { requireAdmin, requireAuth } from '../middleware/auth.js';
import { requireCsrf } from '../middleware/csrf.js';
import { createSignedAnchor, verifyAuditChain } from '../services/audit.js';
import { authorizeDocumentAccess } from '../services/authorization.js';

export const auditRouter = Router();

auditRouter.get('/', requireAuth, async (req, res, next) => {
  try {
    const prisma = getPrisma();
    const user = req.authUser!;

    const actionParam = typeof req.query.action === 'string' ? req.query.action.toUpperCase() : undefined;
    const documentId = typeof req.query.documentId === 'string' && req.query.documentId ? req.query.documentId : undefined;
    const from = typeof req.query.from === 'string' && req.query.from ? new Date(req.query.from) : undefined;
    const to = typeof req.query.to === 'string' && req.query.to ? new Date(req.query.to) : undefined;
    const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 50));
    const offset = Math.max(0, Number(req.query.offset) || 0);

    const validAction =
      actionParam && Object.values(AuditAction).includes(actionParam as AuditAction)
        ? (actionParam as AuditAction)
        : undefined;

    const where: Prisma.AuditLogWhereInput = {
      ...(validAction ? { action: validAction } : {}),
      ...(documentId ? { documentId } : {}),
      ...(from || to
        ? {
            timestamp: {
              ...(from && !Number.isNaN(from.getTime()) ? { gte: from } : {}),
              ...(to && !Number.isNaN(to.getTime()) ? { lte: to } : {}),
            },
          }
        : {}),
      // Non-admin users only see their own actions or events on documents they own.
      ...(user.role === 'ADMIN'
        ? {}
        : {
            OR: [
              { actorId: user.id },
              { document: { ownerId: user.id } },
            ],
          }),
    };

    const [logs, total] = await Promise.all([
      prisma.auditLog.findMany({
        where,
        orderBy: { sequence: 'desc' },
        take: limit,
        skip: offset,
      }),
      prisma.auditLog.count({ where }),
    ]);

    res.json({ logs, total, limit, offset });
  } catch (err) {
    next(err);
  }
});

auditRouter.get('/documents/:documentId', requireAuth, async (req, res, next) => {
  try {
    const prisma = getPrisma();
    const user = req.authUser!;
    const documentId = String(req.params.documentId);

    const authz = await authorizeDocumentAccess(prisma, {
      documentId,
      actorId: user.id,
      operation: 'VIEW',
    });

    const logs = await prisma.auditLog.findMany({
      where: {
        documentId: authz.document.id,
        ...(authz.effectivePermission === 'OWNER' || user.role === 'ADMIN'
          ? {}
          : { actorId: user.id }),
      },
      orderBy: { sequence: 'desc' },
      take: 100,
    });

    res.json({ logs });
  } catch (err) {
    next(err);
  }
});

auditRouter.get('/verify', requireAuth, async (req, res, next) => {
  try {
    const prisma = getPrisma();
    const user = req.authUser!;
    const verification = await verifyAuditChain(prisma);
    const latestAnchor = await prisma.auditAnchor.findFirst({
      orderBy: { anchoredAt: 'desc' },
    });

    await prisma.onboardingProgress.upsert({
      where: { userId: user.id },
      update: { reviewedAuditLog: true },
      create: { userId: user.id, reviewedAuditLog: true },
    });

    await prisma.task.updateMany({
      where: { userId: user.id, systemKey: 'verify_audit_chain', status: { not: 'DONE' } },
      data: { status: 'DONE' },
    });

    res.json({
      ...verification,
      latestAnchor,
    });
  } catch (err) {
    next(err);
  }
});

auditRouter.post('/anchor', requireAuth, requireCsrf, requireAdmin, async (_req, res, next) => {
  try {
    const prisma = getPrisma();
    const anchor = await createSignedAnchor(prisma);
    res.status(201).json({ anchor });
  } catch (err) {
    next(err);
  }
});

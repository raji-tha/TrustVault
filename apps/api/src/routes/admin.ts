import { Router } from 'express';
import { getPrisma } from '../db/prisma.js';
import { requireAdmin, requireAuth } from '../middleware/auth.js';
import { appendAuditLog, verifyAuditChain } from '../services/audit.js';

export const adminRouter = Router();

adminRouter.use(requireAuth, requireAdmin);

adminRouter.get('/overview', async (req, res, next) => {
  try {
    const prisma = getPrisma();
    const admin = req.authUser!;

    await prisma.$transaction(async (tx) => {
      await appendAuditLog(tx, {
        actorId: admin.id,
        actorEmailSnapshot: admin.email,
        action: 'ADMIN_ACCESS',
        metadata: { route: '/api/admin/overview' },
      });
    });

    const [
      userCount,
      documentCount,
      activeShareCount,
      paymentSuccessCount,
      storageAgg,
      chainStatus,
    ] = await Promise.all([
      prisma.user.count({ where: { deletedAt: null } }),
      prisma.document.count({ where: { deletedAt: null } }),
      prisma.documentShare.count({ where: { status: 'ACTIVE' } }),
      prisma.payment.count({ where: { status: 'CAPTURED' } }),
      prisma.document.aggregate({
        where: { deletedAt: null },
        _sum: { sizeBytes: true },
      }),
      verifyAuditChain(prisma),
    ]);

    res.json({
      stats: {
        userCount,
        documentCount,
        activeShareCount,
        paymentSuccessCount,
        totalStorageBytes: Number(storageAgg._sum.sizeBytes ?? BigInt(0)),
      },
      chainStatus,
    });
  } catch (err) {
    next(err);
  }
});

adminRouter.get('/users', async (req, res, next) => {
  try {
    const prisma = getPrisma();
    const admin = req.authUser!;

    await prisma.$transaction(async (tx) => {
      await appendAuditLog(tx, {
        actorId: admin.id,
        actorEmailSnapshot: admin.email,
        action: 'ADMIN_ACCESS',
        metadata: { route: '/api/admin/users' },
      });
    });

    const users = await prisma.user.findMany({
      where: { deletedAt: null },
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        email: true,
        name: true,
        role: true,
        avatarColor: true,
        createdAt: true,
        _count: {
          select: {
            ownedDocuments: true,
            receivedShares: true,
          },
        },
        subscriptions: {
          where: { status: 'ACTIVE' },
          orderBy: { createdAt: 'desc' },
          take: 1,
          include: {
            plan: { select: { code: true, name: true } },
          },
        },
      },
    });

    res.json({ users });
  } catch (err) {
    next(err);
  }
});

adminRouter.get('/audit', async (req, res, next) => {
  try {
    const prisma = getPrisma();
    const admin = req.authUser!;

    await prisma.$transaction(async (tx) => {
      await appendAuditLog(tx, {
        actorId: admin.id,
        actorEmailSnapshot: admin.email,
        action: 'ADMIN_ACCESS',
        metadata: { route: '/api/admin/audit' },
      });
    });

    const logs = await prisma.auditLog.findMany({
      orderBy: { sequence: 'desc' },
      take: 150,
    });

    res.json({ logs });
  } catch (err) {
    next(err);
  }
});

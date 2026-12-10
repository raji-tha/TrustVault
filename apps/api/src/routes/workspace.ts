import crypto from 'node:crypto';
import { Router } from 'express';
import { TaskPriority, TaskStatus } from '@prisma/client';
import { z } from 'zod';
import { getPrisma } from '../db/prisma.js';
import { hashPassword, verifyPassword } from '../lib/crypto.js';
import { badRequest, notFound, unauthorized } from '../lib/errors.js';
import {
  ABSOLUTE_TIMEOUT_MS,
  createServerSession,
  getCookieOptions,
  requireAuth,
  SESSION_COOKIE_NAME,
} from '../middleware/auth.js';
import { requireCsrf } from '../middleware/csrf.js';
import { userSearchRateLimiter } from '../middleware/rateLimit.js';
import { getUserEntitlements } from '../services/entitlements.js';
import { syncSystemTasksForUser } from '../services/notifications.js';
import { realtimeHub } from '../services/realtime.js';

export const workspaceRouter = Router();

const ProfilePatchSchema = z.object({
  name: z.string().trim().min(2).max(80).optional(),
  avatarColor: z
    .string()
    .regex(/^#[0-9A-Fa-f]{6}$/)
    .optional(),
  notifyOnShare: z.boolean().optional(),
  notifyOnRevoke: z.boolean().optional(),
  notifyOnExpiry: z.boolean().optional(),
  notifyOnPayment: z.boolean().optional(),
});

const ChangePasswordSchema = z.object({
  currentPassword: z.string().min(1).max(128),
  newPassword: z
    .string()
    .min(8, 'New password must be at least 8 characters')
    .max(128)
    .regex(/[a-z]/, 'Must include a lowercase letter')
    .regex(/[A-Z]/, 'Must include an uppercase letter')
    .regex(/[0-9]/, 'Must include a number'),
});

const TaskCreateSchema = z.object({
  title: z.string().trim().min(1).max(160),
  description: z.string().trim().max(1000).nullable().optional(),
  dueDate: z.string().datetime().nullable().optional(),
  priority: z.nativeEnum(TaskPriority).default('MEDIUM'),
  documentId: z.string().uuid().nullable().optional(),
});

const TaskPatchSchema = z.object({
  title: z.string().trim().min(1).max(160).optional(),
  description: z.string().trim().max(1000).nullable().optional(),
  dueDate: z.string().datetime().nullable().optional(),
  status: z.nativeEnum(TaskStatus).optional(),
  priority: z.nativeEnum(TaskPriority).optional(),
});

const OnboardingPatchSchema = z.object({
  uploadedDocument: z.boolean().optional(),
  sharedDocument: z.boolean().optional(),
  reviewedAuditLog: z.boolean().optional(),
  configuredSecurity: z.boolean().optional(),
  dismiss: z.boolean().optional(),
});

// Profile
workspaceRouter.get('/profile', requireAuth, (req, res) => {
  res.json({ profile: req.authUser });
});

workspaceRouter.patch('/profile', requireAuth, requireCsrf, async (req, res, next) => {
  try {
    const prisma = getPrisma();
    const user = req.authUser!;
    const parsed = ProfilePatchSchema.parse(req.body);

    const updated = await prisma.user.update({
      where: { id: user.id },
      data: parsed,
      select: {
        id: true,
        email: true,
        name: true,
        role: true,
        avatarColor: true,
        notifyOnShare: true,
        notifyOnRevoke: true,
        notifyOnExpiry: true,
        notifyOnPayment: true,
      },
    });

    res.json({ profile: updated });
  } catch (err) {
    next(err);
  }
});

workspaceRouter.post('/profile/password', requireAuth, requireCsrf, async (req, res, next) => {
  try {
    const prisma = getPrisma();
    const user = req.authUser!;
    const parsed = ChangePasswordSchema.parse(req.body);

    const dbUser = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    const matches = await verifyPassword(parsed.currentPassword, dbUser.passwordHash);
    if (!matches) {
      throw unauthorized('Current password is incorrect', 'INVALID_CURRENT_PASSWORD');
    }

    const newHash = await hashPassword(parsed.newPassword);
    const now = new Date();

    await prisma.$transaction(async (tx) => {
      await tx.user.update({
        where: { id: user.id },
        data: { passwordHash: newHash },
      });

      // Invalidate ALL active sessions on password change.
      await tx.session.updateMany({
        where: { userId: user.id, revokedAt: null },
        data: { revokedAt: now },
      });

      await tx.onboardingProgress.upsert({
        where: { userId: user.id },
        update: { configuredSecurity: true },
        create: { userId: user.id, configuredSecurity: true },
      });
    });

    // Issue fresh rotated session for this client
    const { session, rawToken } = await createServerSession({
      userId: user.id,
      userAgent: req.get('user-agent'),
      ipAddress: req.ip,
    });
    res.cookie(SESSION_COOKIE_NAME, rawToken, getCookieOptions(ABSOLUTE_TIMEOUT_MS));

    res.json({ ok: true, csrfToken: session.csrfToken });
  } catch (err) {
    next(err);
  }
});

// Sessions
workspaceRouter.get('/sessions', requireAuth, async (req, res, next) => {
  try {
    const prisma = getPrisma();
    const now = new Date();
    const sessions = await prisma.session.findMany({
      where: {
        userId: req.authUser!.id,
        revokedAt: null,
        idleExpiresAt: { gt: now },
        absoluteExpiresAt: { gt: now },
      },
      orderBy: { lastActiveAt: 'desc' },
      select: {
        id: true,
        deviceLabel: true,
        ipAddress: true,
        lastActiveAt: true,
        idleExpiresAt: true,
        absoluteExpiresAt: true,
        createdAt: true,
      },
    });

    res.json({
      sessions: sessions.map((s) => ({
        ...s,
        isCurrent: s.id === req.sessionId,
      })),
    });
  } catch (err) {
    next(err);
  }
});

workspaceRouter.delete('/sessions/:id', requireAuth, requireCsrf, async (req, res, next) => {
  try {
    const prisma = getPrisma();
    const user = req.authUser!;
    const targetId = String(req.params.id);

    const session = await prisma.session.findFirst({
      where: { id: targetId, userId: user.id },
    });

    if (!session) {
      throw notFound('Session not found');
    }

    await prisma.$transaction(async (tx) => {
      await tx.session.update({
        where: { id: session.id },
        data: { revokedAt: new Date() },
      });
      await tx.onboardingProgress.upsert({
        where: { userId: user.id },
        update: { configuredSecurity: true },
        create: { userId: user.id, configuredSecurity: true },
      });
    });

    if (session.id === req.sessionId) {
      res.clearCookie(SESSION_COOKIE_NAME, getCookieOptions());
    }

    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

// Notifications
workspaceRouter.get('/notifications', requireAuth, async (req, res, next) => {
  try {
    const prisma = getPrisma();
    const user = req.authUser!;
    const notifications = await prisma.notification.findMany({
      where: { userId: user.id },
      orderBy: { createdAt: 'desc' },
      take: 100,
    });
    const unreadCount = await prisma.notification.count({
      where: { userId: user.id, isRead: false },
    });
    res.json({ notifications, unreadCount });
  } catch (err) {
    next(err);
  }
});

workspaceRouter.patch('/notifications/:id/read', requireAuth, requireCsrf, async (req, res, next) => {
  try {
    const prisma = getPrisma();
    const user = req.authUser!;
    const id = String(req.params.id);

    const existing = await prisma.notification.findFirst({
      where: { id, userId: user.id },
    });
    if (!existing) {
      throw notFound('Notification not found');
    }

    const updated = await prisma.notification.update({
      where: { id: existing.id },
      data: { isRead: true, readAt: existing.readAt ?? new Date() },
    });
    res.json({ notification: updated });
  } catch (err) {
    next(err);
  }
});

workspaceRouter.post('/notifications/read-all', requireAuth, requireCsrf, async (req, res, next) => {
  try {
    const prisma = getPrisma();
    const user = req.authUser!;
    await prisma.notification.updateMany({
      where: { userId: user.id, isRead: false },
      data: { isRead: true, readAt: new Date() },
    });
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

// Tasks
workspaceRouter.get('/tasks', requireAuth, async (req, res, next) => {
  try {
    const prisma = getPrisma();
    const user = req.authUser!;
    const entitlements = await getUserEntitlements(prisma, user.id);
    await syncSystemTasksForUser(
      prisma,
      user.id,
      entitlements.storageUsedBytes,
      entitlements.plan.maxStorageBytes,
    );

    const tasks = await prisma.task.findMany({
      where: { userId: user.id },
      orderBy: [{ status: 'asc' }, { dueDate: 'asc' }, { createdAt: 'desc' }],
      include: {
        document: {
          select: { id: true, title: true, deletedAt: true },
        },
      },
    });

    res.json({
      tasks: tasks.map((t) => ({
        ...t,
        document: t.document && !t.document.deletedAt ? { id: t.document.id, title: t.document.title } : null,
      })),
    });
  } catch (err) {
    next(err);
  }
});

workspaceRouter.post('/tasks', requireAuth, requireCsrf, async (req, res, next) => {
  try {
    const prisma = getPrisma();
    const user = req.authUser!;
    const parsed = TaskCreateSchema.parse(req.body);

    if (parsed.documentId) {
      const doc = await prisma.document.findFirst({
        where: {
          id: parsed.documentId,
          deletedAt: null,
          OR: [
            { ownerId: user.id },
            { shares: { some: { recipientId: user.id, status: 'ACTIVE' } } },
          ],
        },
      });
      if (!doc) {
        throw badRequest('Linked document not found or inaccessible');
      }
    }

    const task = await prisma.task.create({
      data: {
        userId: user.id,
        title: parsed.title,
        description: parsed.description ?? null,
        dueDate: parsed.dueDate ? new Date(parsed.dueDate) : null,
        priority: parsed.priority,
        documentId: parsed.documentId ?? null,
        status: 'OPEN',
        isSystemGenerated: false,
      },
    });

    realtimeHub.emitToUser(user.id, 'task:updated', { taskId: task.id });
    res.status(201).json({ task });
  } catch (err) {
    next(err);
  }
});

workspaceRouter.patch('/tasks/:id', requireAuth, requireCsrf, async (req, res, next) => {
  try {
    const prisma = getPrisma();
    const user = req.authUser!;
    const id = String(req.params.id);
    const parsed = TaskPatchSchema.parse(req.body);

    const existing = await prisma.task.findFirst({
      where: { id, userId: user.id },
    });
    if (!existing) {
      throw notFound('Task not found');
    }

    const updated = await prisma.task.update({
      where: { id: existing.id },
      data: {
        ...(parsed.title !== undefined ? { title: parsed.title } : {}),
        ...(parsed.description !== undefined ? { description: parsed.description } : {}),
        ...(parsed.dueDate !== undefined
          ? { dueDate: parsed.dueDate ? new Date(parsed.dueDate) : null }
          : {}),
        ...(parsed.status !== undefined ? { status: parsed.status } : {}),
        ...(parsed.priority !== undefined ? { priority: parsed.priority } : {}),
      },
    });

    realtimeHub.emitToUser(user.id, 'task:updated', { taskId: updated.id });
    res.json({ task: updated });
  } catch (err) {
    next(err);
  }
});

workspaceRouter.delete('/tasks/:id', requireAuth, requireCsrf, async (req, res, next) => {
  try {
    const prisma = getPrisma();
    const user = req.authUser!;
    const id = String(req.params.id);

    const existing = await prisma.task.findFirst({
      where: { id, userId: user.id },
    });
    if (!existing) {
      throw notFound('Task not found');
    }

    await prisma.task.delete({ where: { id: existing.id } });
    realtimeHub.emitToUser(user.id, 'task:updated', { taskId: existing.id });
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

// Dashboard summary
workspaceRouter.get('/dashboard/stats', requireAuth, async (req, res, next) => {
  try {
    const prisma = getPrisma();
    const user = req.authUser!;
    const now = new Date();

    const entitlements = await getUserEntitlements(prisma, user.id);
    await syncSystemTasksForUser(
      prisma,
      user.id,
      entitlements.storageUsedBytes,
      entitlements.plan.maxStorageBytes,
    );

    const [
      totalOwnedDocuments,
      activeSharesCount,
      receivedDocumentsCount,
      openTasksCount,
      unreadNotificationsCount,
      recentActivity,
      onboardingProgress,
      openTasks,
    ] = await Promise.all([
      prisma.document.count({ where: { ownerId: user.id, deletedAt: null } }),
      prisma.documentShare.count({
        where: {
          grantedById: user.id,
          status: 'ACTIVE',
          OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
          document: { deletedAt: null },
        },
      }),
      prisma.documentShare.count({
        where: {
          recipientId: user.id,
          status: 'ACTIVE',
          OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
          document: { deletedAt: null },
        },
      }),
      prisma.task.count({ where: { userId: user.id, status: { not: 'DONE' } } }),
      prisma.notification.count({ where: { userId: user.id, isRead: false } }),
      prisma.auditLog.findMany({
        where: {
          OR: [{ actorId: user.id }, { document: { ownerId: user.id } }],
        },
        orderBy: { sequence: 'desc' },
        take: 10,
      }),
      prisma.onboardingProgress.findUnique({ where: { userId: user.id } }),
      prisma.task.findMany({
        where: { userId: user.id, status: { not: 'DONE' } },
        orderBy: [{ priority: 'desc' }, { dueDate: 'asc' }, { createdAt: 'desc' }],
        take: 5,
      }),
    ]);

    res.json({
      stats: {
        totalOwnedDocuments,
        activeSharesCount,
        receivedDocumentsCount,
        openTasksCount,
        unreadNotificationsCount,
      },
      entitlements,
      recentActivity,
      onboardingProgress,
      openTasks,
    });
  } catch (err) {
    next(err);
  }
});

// Onboarding checklist persistence
workspaceRouter.patch('/onboarding', requireAuth, requireCsrf, async (req, res, next) => {
  try {
    const prisma = getPrisma();
    const user = req.authUser!;
    const parsed = OnboardingPatchSchema.parse(req.body);

    const updated = await prisma.onboardingProgress.upsert({
      where: { userId: user.id },
      update: {
        ...(parsed.uploadedDocument !== undefined ? { uploadedDocument: parsed.uploadedDocument } : {}),
        ...(parsed.sharedDocument !== undefined ? { sharedDocument: parsed.sharedDocument } : {}),
        ...(parsed.reviewedAuditLog !== undefined ? { reviewedAuditLog: parsed.reviewedAuditLog } : {}),
        ...(parsed.configuredSecurity !== undefined
          ? { configuredSecurity: parsed.configuredSecurity }
          : {}),
        ...(parsed.dismiss ? { dismissedAt: new Date() } : {}),
      },
      create: {
        userId: user.id,
        uploadedDocument: parsed.uploadedDocument ?? false,
        sharedDocument: parsed.sharedDocument ?? false,
        reviewedAuditLog: parsed.reviewedAuditLog ?? false,
        configuredSecurity: parsed.configuredSecurity ?? false,
        dismissedAt: parsed.dismiss ? new Date() : null,
      },
    });

    res.json({ onboarding: updated });
  } catch (err) {
    next(err);
  }
});

// User lookup for sharing (limited fields, rate-limited)
workspaceRouter.get('/users/search', requireAuth, userSearchRateLimiter, async (req, res, next) => {
  try {
    const prisma = getPrisma();
    const user = req.authUser!;
    const q = typeof req.query.q === 'string' ? req.query.q.trim().toLowerCase() : '';

    if (q.length < 2) {
      res.json({ users: [] });
      return;
    }

    const users = await prisma.user.findMany({
      where: {
        id: { not: user.id },
        deletedAt: null,
        email: { contains: q, mode: 'insensitive' },
      },
      take: 8,
      select: {
        id: true,
        email: true,
        name: true,
        avatarColor: true,
      },
    });

    res.json({ users });
  } catch (err) {
    next(err);
  }
});

// Real-time Server-Sent Events stream
workspaceRouter.get('/events', requireAuth, (req, res) => {
  const user = req.authUser!;
  const clientId = crypto.randomUUID();
  const cleanup = realtimeHub.subscribe(user.id, clientId, res);
  req.on('close', cleanup);
});

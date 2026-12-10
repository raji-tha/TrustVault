import { Router } from 'express';
import { PlanCode, Role } from '@prisma/client';
import { z } from 'zod';
import { getPrisma } from '../db/prisma.js';
import { hashPassword, verifyPassword } from '../lib/crypto.js';
import { badRequest, conflict, unauthorized } from '../lib/errors.js';
import { authRateLimiter } from '../middleware/rateLimit.js';
import {
  createServerSession,
  getCookieOptions,
  requireAuth,
  SESSION_COOKIE_NAME,
  ABSOLUTE_TIMEOUT_MS,
} from '../middleware/auth.js';
import { requireCsrf } from '../middleware/csrf.js';
import { appendAuditLog } from '../services/audit.js';
import { createNotification } from '../services/notifications.js';
import { getUserEntitlements } from '../services/entitlements.js';

export const authRouter = Router();

const RegisterSchema = z.object({
  name: z.string().trim().min(2, 'Name must be at least 2 characters').max(80),
  email: z.string().trim().email('Valid email is required').max(160),
  password: z
    .string()
    .min(8, 'Password must be at least 8 characters')
    .max(128)
    .regex(/[a-z]/, 'Password must include a lowercase letter')
    .regex(/[A-Z]/, 'Password must include an uppercase letter')
    .regex(/[0-9]/, 'Password must include a number'),
});

const LoginSchema = z.object({
  email: z.string().trim().email(),
  password: z.string().min(1).max(128),
});

// Precomputed dummy bcrypt hash so missing-user login still spends equal verification time.
const DUMMY_PASSWORD_HASH = '$2a$12$C6UzMDM.H6dfI/f/IKcEeO9pM4G6sW3cO0M0N7U8M9vQ2Q7G1x6W2';

authRouter.post('/register', authRateLimiter, async (req, res, next) => {
  try {
    const parsed = RegisterSchema.parse(req.body);
    const email = parsed.email.toLowerCase();
    const prisma = getPrisma();

    const existing = await prisma.user.findUnique({ where: { email } });
    if (existing) {
      throw conflict('An account with this email already exists', 'EMAIL_EXISTS');
    }

    const freePlan = await prisma.subscriptionPlan.findUnique({
      where: { code: PlanCode.FREE },
    });
    if (!freePlan) {
      throw badRequest('Subscription plans are not initialized');
    }

    const passwordHash = await hashPassword(parsed.password);
    const user = await prisma.$transaction(async (tx) => {
      const created = await tx.user.create({
        data: {
          email,
          name: parsed.name,
          passwordHash,
          role: Role.USER,
          avatarColor: '#6D28D9',
          subscriptions: {
            create: {
              planId: freePlan.id,
              status: 'ACTIVE',
              currentPeriodStart: new Date(),
            },
          },
          onboardingProgress: {
            create: {},
          },
        },
      });

      await appendAuditLog(tx, {
        actorId: created.id,
        actorEmailSnapshot: created.email,
        action: 'REGISTER',
        metadata: { method: 'email_password' },
      });

      await createNotification(tx, {
        userId: created.id,
        type: 'SYSTEM_WELCOME',
        title: 'Welcome to TrustVault',
        message: 'Your private vault is ready on the Free plan. Upload your first document to begin.',
        link: '/upload',
      });

      return created;
    });

    const { session, rawToken } = await createServerSession({
      userId: user.id,
      userAgent: req.get('user-agent'),
      ipAddress: req.ip,
    });

    res.cookie(SESSION_COOKIE_NAME, rawToken, getCookieOptions(ABSOLUTE_TIMEOUT_MS));

    const [entitlements, onboarding] = await Promise.all([
      getUserEntitlements(prisma, user.id),
      prisma.onboardingProgress.findUnique({ where: { userId: user.id } }),
    ]);

    res.status(201).json({
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
        role: user.role,
        avatarColor: user.avatarColor,
        notifyOnShare: user.notifyOnShare,
        notifyOnRevoke: user.notifyOnRevoke,
        notifyOnExpiry: user.notifyOnExpiry,
        notifyOnPayment: user.notifyOnPayment,
      },
      csrfToken: session.csrfToken,
      entitlements,
      onboarding,
    });
  } catch (err) {
    next(err);
  }
});

authRouter.post('/login', authRateLimiter, async (req, res, next) => {
  try {
    const parsed = LoginSchema.parse(req.body);
    const email = parsed.email.toLowerCase();
    const prisma = getPrisma();

    const user = await prisma.user.findUnique({ where: { email } });
    const hashToCheck = user && !user.deletedAt ? user.passwordHash : DUMMY_PASSWORD_HASH;
    const valid = await verifyPassword(parsed.password, hashToCheck);

    if (!user || user.deletedAt !== null || !valid) {
      // Generic message avoids revealing whether email exists.
      throw unauthorized('Invalid email or password', 'INVALID_CREDENTIALS');
    }

    await prisma.$transaction(async (tx) => {
      await appendAuditLog(tx, {
        actorId: user.id,
        actorEmailSnapshot: user.email,
        action: 'LOGIN',
        metadata: { ipAddress: req.ip || null },
      });
    });

    // Always issue a brand-new session token on login (session ID rotation).
    const { session, rawToken } = await createServerSession({
      userId: user.id,
      userAgent: req.get('user-agent'),
      ipAddress: req.ip,
    });

    res.cookie(SESSION_COOKIE_NAME, rawToken, getCookieOptions(ABSOLUTE_TIMEOUT_MS));

    const [entitlements, onboarding] = await Promise.all([
      getUserEntitlements(prisma, user.id),
      prisma.onboardingProgress.findUnique({ where: { userId: user.id } }),
    ]);

    res.json({
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
        role: user.role,
        avatarColor: user.avatarColor,
        notifyOnShare: user.notifyOnShare,
        notifyOnRevoke: user.notifyOnRevoke,
        notifyOnExpiry: user.notifyOnExpiry,
        notifyOnPayment: user.notifyOnPayment,
      },
      csrfToken: session.csrfToken,
      entitlements,
      onboarding,
    });
  } catch (err) {
    next(err);
  }
});

authRouter.post('/logout', requireAuth, requireCsrf, async (req, res, next) => {
  try {
    const prisma = getPrisma();
    const user = req.authUser!;
    const sessionId = req.sessionId!;

    await prisma.$transaction(async (tx) => {
      await tx.session.update({
        where: { id: sessionId },
        data: { revokedAt: new Date() },
      });
      await appendAuditLog(tx, {
        actorId: user.id,
        actorEmailSnapshot: user.email,
        action: 'LOGOUT',
        metadata: { sessionId },
      });
    });

    res.clearCookie(SESSION_COOKIE_NAME, getCookieOptions());
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

authRouter.get('/me', requireAuth, async (req, res, next) => {
  try {
    const prisma = getPrisma();
    const user = req.authUser!;
    const [entitlements, onboarding] = await Promise.all([
      getUserEntitlements(prisma, user.id),
      prisma.onboardingProgress.findUnique({ where: { userId: user.id } }),
    ]);

    res.json({
      user,
      csrfToken: req.sessionCsrfToken,
      entitlements,
      onboarding,
    });
  } catch (err) {
    next(err);
  }
});

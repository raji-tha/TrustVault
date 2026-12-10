import type { NextFunction, Request, Response } from 'express';
import type { Role } from '@prisma/client';
import { getPrisma } from '../db/prisma.js';
import { generateOpaqueToken, sha256Hex } from '../lib/crypto.js';
import { unauthorized, forbidden } from '../lib/errors.js';
import { getEnv } from '../config/env.js';

export const SESSION_COOKIE_NAME = 'tv_session';
export const IDLE_TIMEOUT_MS = 2 * 60 * 60 * 1000; // 2 hours idle timeout
export const ABSOLUTE_TIMEOUT_MS = 7 * 24 * 60 * 60 * 1000; // 7 days absolute timeout

export interface AuthenticatedUser {
  id: string;
  email: string;
  name: string;
  role: Role;
  avatarColor: string;
  notifyOnShare: boolean;
  notifyOnRevoke: boolean;
  notifyOnExpiry: boolean;
  notifyOnPayment: boolean;
}

declare global {
  namespace Express {
    interface Request {
      authUser?: AuthenticatedUser;
      sessionId?: string;
      sessionCsrfToken?: string;
    }
  }
}

export function getCookieOptions(maxAgeMs?: number) {
  const env = getEnv();
  const isProd = env.NODE_ENV === 'production';
  const appOrigin = env.APP_ORIGIN.toLowerCase();
  const isCrossSiteProd = isProd && !appOrigin.includes('localhost');
  return {
    httpOnly: true,
    secure: isProd,
    // Cross-site Vercel frontend -> Render backend over HTTPS requires SameSite=None + Secure.
    sameSite: (isCrossSiteProd ? 'none' : 'lax') as 'none' | 'lax',
    path: '/',
    ...(maxAgeMs !== undefined ? { maxAge: maxAgeMs } : {}),
  };
}

export async function createServerSession(params: {
  userId: string;
  userAgent?: string;
  ipAddress?: string;
}) {
  const prisma = getPrisma();
  const rawToken = generateOpaqueToken(32);
  const tokenHash = sha256Hex(rawToken);
  const csrfToken = generateOpaqueToken(24);
  const now = new Date();
  const idleExpiresAt = new Date(now.getTime() + IDLE_TIMEOUT_MS);
  const absoluteExpiresAt = new Date(now.getTime() + ABSOLUTE_TIMEOUT_MS);
  const deviceLabel = parseDeviceLabel(params.userAgent);

  const session = await prisma.session.create({
    data: {
      userId: params.userId,
      tokenHash,
      csrfToken,
      deviceLabel,
      userAgent: params.userAgent?.slice(0, 300) ?? null,
      ipAddress: params.ipAddress?.slice(0, 80) ?? null,
      lastActiveAt: now,
      idleExpiresAt,
      absoluteExpiresAt,
    },
  });

  return { session, rawToken };
}

function parseDeviceLabel(ua?: string): string {
  if (!ua) return 'Unknown Client';
  const browser = ua.includes('Edg')
    ? 'Edge'
    : ua.includes('Chrome')
      ? 'Chrome'
      : ua.includes('Firefox')
        ? 'Firefox'
        : ua.includes('Safari')
          ? 'Safari'
          : 'API Client';
  const os = ua.includes('Windows')
    ? 'Windows'
    : ua.includes('Mac OS')
      ? 'macOS'
      : ua.includes('Linux')
        ? 'Linux'
        : ua.includes('Android')
          ? 'Android'
          : ua.includes('iPhone') || ua.includes('iPad')
            ? 'iOS'
            : 'Desktop';
  return `${browser} on ${os}`;
}

export async function requireAuth(req: Request, _res: Response, next: NextFunction): Promise<void> {
  try {
    const rawToken = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
    if (!rawToken || typeof rawToken !== 'string' || rawToken.length < 32) {
      throw unauthorized('Authentication required');
    }

    const tokenHash = sha256Hex(rawToken);
    const prisma = getPrisma();
    const session = await prisma.session.findUnique({
      where: { tokenHash },
      include: { user: true },
    });

    const now = new Date();
    if (
      !session ||
      session.revokedAt !== null ||
      session.idleExpiresAt <= now ||
      session.absoluteExpiresAt <= now ||
      session.user.deletedAt !== null
    ) {
      throw unauthorized('Session is invalid or expired');
    }

    // Slide idle window forward (capped by absoluteExpiresAt)
    const nextIdle = new Date(
      Math.min(now.getTime() + IDLE_TIMEOUT_MS, session.absoluteExpiresAt.getTime()),
    );

    if (now.getTime() - session.lastActiveAt.getTime() > 30_000) {
      await prisma.session.update({
        where: { id: session.id },
        data: {
          lastActiveAt: now,
          idleExpiresAt: nextIdle,
        },
      });
    }

    req.authUser = {
      id: session.user.id,
      email: session.user.email,
      name: session.user.name,
      role: session.user.role,
      avatarColor: session.user.avatarColor,
      notifyOnShare: session.user.notifyOnShare,
      notifyOnRevoke: session.user.notifyOnRevoke,
      notifyOnExpiry: session.user.notifyOnExpiry,
      notifyOnPayment: session.user.notifyOnPayment,
    };
    req.sessionId = session.id;
    req.sessionCsrfToken = session.csrfToken;
    next();
  } catch (err) {
    next(err);
  }
}

export function requireAdmin(req: Request, _res: Response, next: NextFunction): void {
  if (!req.authUser) {
    next(unauthorized('Authentication required'));
    return;
  }
  if (req.authUser.role !== 'ADMIN') {
    next(forbidden('Administrator privileges required', 'ADMIN_REQUIRED'));
    return;
  }
  next();
}

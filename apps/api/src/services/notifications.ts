import type { Notification, Prisma, PrismaClient } from '@prisma/client';
import { realtimeHub } from './realtime.js';

export interface CreateNotificationInput {
  userId: string;
  type: string;
  title: string;
  message: string;
  link?: string | null;
}

export async function createNotification(
  tx: Prisma.TransactionClient | PrismaClient,
  input: CreateNotificationInput,
): Promise<Notification> {
  const notif = await tx.notification.create({
    data: {
      userId: input.userId,
      type: input.type,
      title: input.title,
      message: input.message,
      link: input.link ?? null,
    },
  });
  return notif;
}

export function pushNotificationRealtime(notification: Notification): void {
  realtimeHub.emitToUser(notification.userId, 'notification:new', {
    id: notification.id,
    type: notification.type,
    title: notification.title,
    message: notification.message,
    link: notification.link,
    isRead: notification.isRead,
    createdAt: notification.createdAt,
  });
}

export async function upsertSystemTask(
  prisma: PrismaClient,
  params: {
    userId: string;
    systemKey: string;
    title: string;
    description: string;
    priority: 'LOW' | 'MEDIUM' | 'HIGH';
    dueDate?: Date | null;
    documentId?: string | null;
  },
): Promise<void> {
  await prisma.task.upsert({
    where: {
      userId_systemKey: {
        userId: params.userId,
        systemKey: params.systemKey,
      },
    },
    update: {
      title: params.title,
      description: params.description,
      priority: params.priority,
      dueDate: params.dueDate ?? null,
    },
    create: {
      userId: params.userId,
      documentId: params.documentId ?? null,
      title: params.title,
      description: params.description,
      priority: params.priority,
      dueDate: params.dueDate ?? null,
      status: 'OPEN',
      isSystemGenerated: true,
      systemKey: params.systemKey,
    },
  });
}

/**
 * Evaluates real user state (storage usage >= 90%, shares expiring within 3 days,
 * paid subscriptions renewing within 5 days) and creates persistent system tasks.
 */
export async function syncSystemTasksForUser(
  prisma: PrismaClient,
  userId: string,
  storageUsedBytes: number,
  maxStorageBytes: number,
): Promise<void> {
  const now = new Date();
  const threeDaysFromNow = new Date(now.getTime() + 3 * 24 * 60 * 60 * 1000);
  const fiveDaysFromNow = new Date(now.getTime() + 5 * 24 * 60 * 60 * 1000);

  if (maxStorageBytes > 0 && storageUsedBytes / maxStorageBytes >= 0.9) {
    await upsertSystemTask(prisma, {
      userId,
      systemKey: 'storage_90_percent',
      title: 'Vault storage is 90% full',
      description: 'Remove unused documents or upgrade your subscription plan to avoid upload interruptions.',
      priority: 'HIGH',
      dueDate: threeDaysFromNow,
    });
  }

  const expiringShares = await prisma.documentShare.findMany({
    where: {
      grantedById: userId,
      status: 'ACTIVE',
      expiresAt: {
        gt: now,
        lte: threeDaysFromNow,
      },
      document: { deletedAt: null },
    },
    include: {
      document: { select: { id: true, title: true } },
    },
    take: 5,
  });

  for (const share of expiringShares) {
    await upsertSystemTask(prisma, {
      userId,
      systemKey: `share_expiring_${share.id}`,
      title: `Share expires within 3 days: ${share.document.title}`,
      description: 'Review whether this recipient still needs access or extend the expiry date.',
      priority: 'MEDIUM',
      dueDate: share.expiresAt,
      documentId: share.documentId,
    });
  }

  const renewingSub = await prisma.userSubscription.findFirst({
    where: {
      userId,
      status: 'ACTIVE',
      currentPeriodEnd: {
        gt: now,
        lte: fiveDaysFromNow,
      },
    },
    include: { plan: true },
  });

  if (renewingSub && renewingSub.plan.code !== 'FREE') {
    await upsertSystemTask(prisma, {
      userId,
      systemKey: `sub_renewal_${renewingSub.id}`,
      title: `${renewingSub.plan.name} subscription renews soon`,
      description: 'Review your active plan and billing history before the upcoming renewal date.',
      priority: 'LOW',
      dueDate: renewingSub.currentPeriodEnd,
    });
  }

  const onboarding = await prisma.onboardingProgress.findUnique({
    where: { userId },
    select: { reviewedAuditLog: true, uploadedDocument: true },
  });
  if (onboarding?.uploadedDocument && !onboarding.reviewedAuditLog) {
    await upsertSystemTask(prisma, {
      userId,
      systemKey: 'verify_audit_chain',
      title: 'Verify audit chain integrity',
      description: 'Run cryptographic SHA-256 verification on your tamper-evident audit ledger.',
      priority: 'MEDIUM',
      dueDate: fiveDaysFromNow,
    });
  }
}

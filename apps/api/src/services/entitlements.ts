import { PlanCode, type PrismaClient, type SubscriptionPlan } from '@prisma/client';

export interface UserEntitlements {
  plan: {
    id: string;
    code: PlanCode;
    name: string;
    description: string;
    priceInrPaise: number;
    currency: string;
    maxStorageBytes: number;
    maxFileSizeBytes: number;
    features: string[];
  };
  subscriptionStatus: string;
  currentPeriodStart: Date | null;
  currentPeriodEnd: Date | null;
  cancelAtPeriodEnd: boolean;
  storageUsedBytes: number;
  storagePercent: number;
}

function serializePlan(plan: SubscriptionPlan) {
  return {
    id: plan.id,
    code: plan.code,
    name: plan.name,
    description: plan.description,
    priceInrPaise: plan.priceInrPaise,
    currency: plan.currency,
    maxStorageBytes: Number(plan.maxStorageBytes),
    maxFileSizeBytes: Number(plan.maxFileSizeBytes),
    features: Array.isArray(plan.features) ? (plan.features as string[]) : [],
  };
}

export async function getUserEntitlements(
  prisma: PrismaClient,
  userId: string,
): Promise<UserEntitlements> {
  const now = new Date();

  const activeSub = await prisma.userSubscription.findFirst({
    where: {
      userId,
      status: 'ACTIVE',
      OR: [{ currentPeriodEnd: null }, { currentPeriodEnd: { gt: now } }],
    },
    orderBy: { createdAt: 'desc' },
    include: { plan: true },
  });

  let effectivePlan: SubscriptionPlan;
  let subscriptionStatus = 'ACTIVE';
  let currentPeriodStart: Date | null = null;
  let currentPeriodEnd: Date | null = null;
  let cancelAtPeriodEnd = false;

  if (activeSub) {
    effectivePlan = activeSub.plan;
    subscriptionStatus = activeSub.status;
    currentPeriodStart = activeSub.currentPeriodStart;
    currentPeriodEnd = activeSub.currentPeriodEnd;
    cancelAtPeriodEnd = activeSub.cancelAtPeriodEnd;
  } else {
    // Expire any stale active subscriptions whose currentPeriodEnd has passed.
    await prisma.userSubscription.updateMany({
      where: {
        userId,
        status: 'ACTIVE',
        currentPeriodEnd: { lte: now },
      },
      data: { status: 'EXPIRED' },
    });

    effectivePlan = await prisma.subscriptionPlan.findUniqueOrThrow({
      where: { code: PlanCode.FREE },
    });
  }

  const agg = await prisma.document.aggregate({
    where: { ownerId: userId, deletedAt: null },
    _sum: { sizeBytes: true },
  });

  const storageUsedBytes = Number(agg._sum.sizeBytes ?? BigInt(0));
  const maxStorageBytes = Number(effectivePlan.maxStorageBytes);
  const storagePercent =
    maxStorageBytes > 0 ? Math.min(100, Math.round((storageUsedBytes / maxStorageBytes) * 1000) / 10) : 0;

  return {
    plan: serializePlan(effectivePlan),
    subscriptionStatus,
    currentPeriodStart,
    currentPeriodEnd,
    cancelAtPeriodEnd,
    storageUsedBytes,
    storagePercent,
  };
}

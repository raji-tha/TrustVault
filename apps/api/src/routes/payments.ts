import crypto from 'node:crypto';
import express, { Router, type Request, type Response, type NextFunction } from 'express';
import { PlanCode } from '@prisma/client';
import { z } from 'zod';
import { getEnv } from '../config/env.js';
import { getPrisma } from '../db/prisma.js';
import { hmacSha256Hex, sha256Hex, timingSafeEqualHex } from '../lib/crypto.js';
import { badRequest, forbidden, notFound, unauthorized } from '../lib/errors.js';
import { requireAuth } from '../middleware/auth.js';
import { requireCsrf } from '../middleware/csrf.js';
import { paymentRateLimiter } from '../middleware/rateLimit.js';
import { appendAuditLog } from '../services/audit.js';
import { getUserEntitlements } from '../services/entitlements.js';
import { createNotification, pushNotificationRealtime } from '../services/notifications.js';
import { realtimeHub } from '../services/realtime.js';

export const paymentsRouter = Router();

const CheckoutSchema = z.object({
  planCode: z.enum([PlanCode.PRO, PlanCode.BUSINESS]),
});

const SandboxCompleteSchema = z.object({
  providerOrderId: z.string().min(1),
  outcome: z.enum(['success', 'failed', 'cancelled']),
});

async function createRazorpayOrder(params: {
  amountInrPaise: number;
  currency: string;
  receipt: string;
  notes: Record<string, string>;
}): Promise<{ id: string }> {
  const env = getEnv();
  if (!env.RAZORPAY_KEY_ID || !env.RAZORPAY_KEY_SECRET) {
    throw badRequest('Razorpay API credentials are not configured');
  }

  const basicAuth = Buffer.from(`${env.RAZORPAY_KEY_ID}:${env.RAZORPAY_KEY_SECRET}`).toString('base64');
  const response = await fetch('https://api.razorpay.com/v1/orders', {
    method: 'POST',
    headers: {
      Authorization: `Basic ${basicAuth}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      amount: params.amountInrPaise,
      currency: params.currency,
      receipt: params.receipt,
      notes: params.notes,
    }),
  });

  if (!response.ok) {
    throw badRequest('Unable to create Razorpay order', 'PROVIDER_ERROR');
  }

  const json = (await response.json()) as { id: string };
  return json;
}

async function fetchRazorpayPaymentStatus(paymentId: string): Promise<{
  status: string;
  amount: number;
  order_id: string;
} | null> {
  const env = getEnv();
  if (env.PAYMENT_MODE !== 'razorpay' || !env.RAZORPAY_KEY_ID || !env.RAZORPAY_KEY_SECRET) {
    return null;
  }
  const basicAuth = Buffer.from(`${env.RAZORPAY_KEY_ID}:${env.RAZORPAY_KEY_SECRET}`).toString('base64');
  const response = await fetch(`https://api.razorpay.com/v1/payments/${encodeURIComponent(paymentId)}`, {
    headers: { Authorization: `Basic ${basicAuth}` },
  });
  if (!response.ok) return null;
  return (await response.json()) as { status: string; amount: number; order_id: string };
}

export async function processVerifiedWebhookPayload(params: {
  rawBody: Buffer;
  signature: string | undefined;
  eventIdHeader?: string;
}): Promise<{ duplicate: boolean; eventType: string; paymentId?: string }> {
  const env = getEnv();
  if (!params.signature) {
    throw unauthorized('Missing webhook signature', 'INVALID_WEBHOOK_SIGNATURE');
  }

  const expectedSig = hmacSha256Hex(env.RAZORPAY_WEBHOOK_SECRET, params.rawBody);
  if (!timingSafeEqualHex(expectedSig, params.signature)) {
    throw unauthorized('Invalid webhook signature', 'INVALID_WEBHOOK_SIGNATURE');
  }

  let body: {
    id?: string;
    event?: string;
    payload?: {
      payment?: {
        entity?: {
          id?: string;
          order_id?: string;
          amount?: number;
          status?: string;
          error_description?: string;
        };
      };
    };
  };

  try {
    body = JSON.parse(params.rawBody.toString('utf8'));
  } catch {
    throw badRequest('Invalid webhook JSON payload');
  }

  const eventType = body.event || '';
  const paymentEntity = body.payload?.payment?.entity;
  const providerOrderId = paymentEntity?.order_id;
  const providerPaymentId = paymentEntity?.id;
  const eventId = params.eventIdHeader || body.id;

  if (!eventId || !eventType || !providerOrderId) {
    throw badRequest('Malformed webhook payload', 'MALFORMED_WEBHOOK');
  }

  const prisma = getPrisma();
  const payloadHash = sha256Hex(params.rawBody);

  // Server-side verification with Razorpay REST API when in live/test razorpay mode
  if (env.PAYMENT_MODE === 'razorpay' && providerPaymentId && eventType === 'payment.captured') {
    const verifiedRemote = await fetchRazorpayPaymentStatus(providerPaymentId);
    if (
      !verifiedRemote ||
      verifiedRemote.status !== 'captured' ||
      verifiedRemote.order_id !== providerOrderId
    ) {
      throw badRequest('Server-side payment verification failed', 'PROVIDER_MISMATCH');
    }
  }

  const outcome = await prisma.$transaction(async (tx) => {
    const existingEvent = await tx.webhookEvent.findUnique({
      where: { providerEventId: eventId },
    });

    if (existingEvent) {
      return { duplicate: true, eventType, paymentId: undefined, notification: null, userId: null };
    }

    await tx.webhookEvent.create({
      data: {
        provider: 'razorpay',
        providerEventId: eventId,
        eventType,
        payloadHash,
        status: 'PROCESSED',
      },
    });

    const payment = await tx.payment.findUnique({
      where: { providerOrderId },
      include: {
        plan: true,
        user: { select: { id: true, email: true, name: true, notifyOnPayment: true } },
      },
    });

    if (!payment) {
      throw notFound('Payment order not found');
    }

    if (eventType === 'payment.captured' || eventType === 'order.paid') {
      if (
        paymentEntity?.amount !== undefined &&
        paymentEntity.amount !== payment.amountInrPaise
      ) {
        throw badRequest('Payment amount mismatch', 'AMOUNT_MISMATCH');
      }

      if (payment.status === 'CAPTURED') {
        return { duplicate: true, eventType, paymentId: payment.id, notification: null, userId: null };
      }

      const now = new Date();
      const periodEnd = new Date(
        now.getTime() + payment.plan.billingPeriodDays * 24 * 60 * 60 * 1000,
      );

      await tx.userSubscription.updateMany({
        where: { userId: payment.userId, status: 'ACTIVE' },
        data: { status: 'CANCELLED', cancelledAt: now },
      });

      const sub = await tx.userSubscription.create({
        data: {
          userId: payment.userId,
          planId: payment.planId,
          status: 'ACTIVE',
          currentPeriodStart: now,
          currentPeriodEnd: periodEnd,
        },
      });

      await tx.payment.update({
        where: { id: payment.id },
        data: {
          status: 'CAPTURED',
          providerPaymentId: providerPaymentId || `pay_${crypto.randomUUID().slice(0, 12)}`,
          subscriptionId: sub.id,
          receiptUrl: `/payments/history?receipt=${encodeURIComponent(payment.receiptNumber)}`,
        },
      });

      await appendAuditLog(tx, {
        actorId: payment.userId,
        actorEmailSnapshot: payment.user.email,
        action: 'PAYMENT_SUCCESS',
        metadata: {
          paymentId: payment.id,
          planCode: payment.plan.code,
          amountInrPaise: payment.amountInrPaise,
          providerOrderId,
          providerPaymentId: providerPaymentId || null,
          eventId,
        },
        idempotencyKey: `pay_success:${payment.id}`,
      });

      const notif = payment.user.notifyOnPayment
        ? await createNotification(tx, {
            userId: payment.userId,
            type: 'PAYMENT_SUCCESS',
            title: `${payment.plan.name} plan activated`,
            message: `Payment ${payment.receiptNumber} succeeded. Your storage quota is now upgraded.`,
            link: '/plans',
          })
        : null;

      return {
        duplicate: false,
        eventType,
        paymentId: payment.id,
        notification: notif,
        userId: payment.userId,
      };
    }

    if (eventType === 'payment.failed' || eventType === 'payment.cancelled') {
      const nextStatus = eventType === 'payment.cancelled' ? 'CANCELLED' : 'FAILED';
      const reason =
        paymentEntity?.error_description ||
        (nextStatus === 'CANCELLED' ? 'Checkout cancelled by user' : 'Payment declined by provider');

      await tx.payment.update({
        where: { id: payment.id },
        data: {
          status: nextStatus,
          providerPaymentId: providerPaymentId || null,
          failureReason: reason,
        },
      });

      await appendAuditLog(tx, {
        actorId: payment.userId,
        actorEmailSnapshot: payment.user.email,
        action: 'PAYMENT_FAILED',
        metadata: {
          paymentId: payment.id,
          planCode: payment.plan.code,
          amountInrPaise: payment.amountInrPaise,
          providerOrderId,
          status: nextStatus,
          reason,
          eventId,
        },
        idempotencyKey: `pay_failed:${payment.id}:${eventId}`,
      });

      const notif = payment.user.notifyOnPayment
        ? await createNotification(tx, {
            userId: payment.userId,
            type: 'PAYMENT_FAILED',
            title: nextStatus === 'CANCELLED' ? 'Checkout cancelled' : 'Payment failed',
            message: `Your payment for ${payment.plan.name} did not complete (${reason}). Your current plan was not changed.`,
            link: '/payments/history',
          })
        : null;

      return {
        duplicate: false,
        eventType,
        paymentId: payment.id,
        notification: notif,
        userId: payment.userId,
      };
    }

    return { duplicate: false, eventType, paymentId: payment.id, notification: null, userId: null };
  });

  if (outcome.notification) {
    pushNotificationRealtime(outcome.notification);
  }
  if (outcome.userId && eventType === 'payment.captured') {
    realtimeHub.emitToUser(outcome.userId, 'subscription:updated', { paymentId: outcome.paymentId });
  }

  return {
    duplicate: outcome.duplicate,
    eventType: outcome.eventType,
    paymentId: outcome.paymentId,
  };
}

// Mounted with raw body parser specifically for webhook HMAC verification
export const webhookHandler = [
  express.raw({ type: 'application/json' }),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const rawBody = Buffer.isBuffer(req.body)
        ? req.body
        : Buffer.from(JSON.stringify(req.body ?? {}));

      const signature = req.header('x-razorpay-signature');
      const eventIdHeader = req.header('x-razorpay-event-id');

      const result = await processVerifiedWebhookPayload({
        rawBody,
        signature,
        eventIdHeader: eventIdHeader || undefined,
      });

      res.json({ ok: true, ...result });
    } catch (err) {
      next(err);
    }
  },
];

paymentsRouter.get('/plans', async (_req, res, next) => {
  try {
    const prisma = getPrisma();
    const plans = await prisma.subscriptionPlan.findMany({
      where: { isActive: true },
      orderBy: { priceInrPaise: 'asc' },
    });

    res.json({
      plans: plans.map((p) => ({
        id: p.id,
        code: p.code,
        name: p.name,
        description: p.description,
        priceInrPaise: p.priceInrPaise,
        currency: p.currency,
        billingPeriodDays: p.billingPeriodDays,
        maxStorageBytes: Number(p.maxStorageBytes),
        maxFileSizeBytes: Number(p.maxFileSizeBytes),
        features: Array.isArray(p.features) ? p.features : [],
      })),
    });
  } catch (err) {
    next(err);
  }
});

paymentsRouter.post(
  '/payments/checkout',
  requireAuth,
  requireCsrf,
  paymentRateLimiter,
  async (req, res, next) => {
    try {
      const prisma = getPrisma();
      const env = getEnv();
      const user = req.authUser!;
      const parsed = CheckoutSchema.parse(req.body);

      const plan = await prisma.subscriptionPlan.findUnique({
        where: { code: parsed.planCode },
      });

      if (!plan || !plan.isActive || plan.priceInrPaise <= 0) {
        throw badRequest('Invalid subscription plan selected');
      }

      const receiptNumber = `TV-${Date.now()}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;

      let providerOrderId: string;
      let checkoutUrl: string;

      if (env.PAYMENT_MODE === 'razorpay') {
        const order = await createRazorpayOrder({
          amountInrPaise: plan.priceInrPaise,
          currency: plan.currency,
          receipt: receiptNumber,
          notes: { userId: user.id, planCode: plan.code },
        });
        providerOrderId = order.id;
        checkoutUrl = '';
      } else {
        providerOrderId = `order_tv_${crypto.randomUUID().replace(/-/g, '').slice(0, 14)}`;
        checkoutUrl = `/sandbox-checkout/${providerOrderId}`;
      }

      const payment = await prisma.$transaction(async (tx) => {
        const created = await tx.payment.create({
          data: {
            userId: user.id,
            planId: plan.id,
            provider: 'razorpay',
            providerOrderId,
            amountInrPaise: plan.priceInrPaise,
            currency: plan.currency,
            status: 'CREATED',
            receiptNumber,
          },
        });

        await appendAuditLog(tx, {
          actorId: user.id,
          actorEmailSnapshot: user.email,
          action: 'PAYMENT_INITIATED',
          metadata: {
            paymentId: created.id,
            planCode: plan.code,
            amountInrPaise: plan.priceInrPaise,
            providerOrderId,
            mode: env.PAYMENT_MODE,
          },
        });

        return created;
      });

      res.status(201).json({
        payment: {
          id: payment.id,
          providerOrderId: payment.providerOrderId,
          amountInrPaise: payment.amountInrPaise,
          currency: payment.currency,
          status: payment.status,
          receiptNumber: payment.receiptNumber,
        },
        plan: {
          code: plan.code,
          name: plan.name,
          priceInrPaise: plan.priceInrPaise,
          currency: plan.currency,
        },
        mode: env.PAYMENT_MODE,
        razorpayKeyId: env.PAYMENT_MODE === 'razorpay' ? env.RAZORPAY_KEY_ID : null,
        checkoutUrl,
      });
    } catch (err) {
      next(err);
    }
  },
);

paymentsRouter.post(
  '/payments/sandbox/complete',
  requireAuth,
  requireCsrf,
  async (req, res, next) => {
    try {
      const env = getEnv();
      if (env.NODE_ENV === 'production' || env.PAYMENT_MODE !== 'local_sandbox') {
        throw forbidden('Sandbox payment completion is disabled in this environment');
      }

      const prisma = getPrisma();
      const user = req.authUser!;
      const parsed = SandboxCompleteSchema.parse(req.body);

      const payment = await prisma.payment.findUnique({
        where: { providerOrderId: parsed.providerOrderId },
      });

      if (!payment || payment.userId !== user.id) {
        throw notFound('Payment order not found');
      }

      const eventType =
        parsed.outcome === 'success'
          ? 'payment.captured'
          : parsed.outcome === 'cancelled'
            ? 'payment.cancelled'
            : 'payment.failed';

      const eventId = `evt_sandbox_${crypto.randomUUID()}`;
      const webhookPayload = {
        id: eventId,
        event: eventType,
        payload: {
          payment: {
            entity: {
              id: `pay_sandbox_${crypto.randomUUID().slice(0, 12)}`,
              order_id: payment.providerOrderId,
              amount: payment.amountInrPaise,
              status: parsed.outcome === 'success' ? 'captured' : parsed.outcome,
              error_description:
                parsed.outcome === 'failed'
                  ? 'Sandbox card declined (test)'
                  : parsed.outcome === 'cancelled'
                    ? 'Cancelled by customer'
                    : undefined,
            },
          },
        },
      };

      const rawBody = Buffer.from(JSON.stringify(webhookPayload), 'utf8');
      const signature = hmacSha256Hex(env.RAZORPAY_WEBHOOK_SECRET, rawBody);

      await processVerifiedWebhookPayload({
        rawBody,
        signature,
        eventIdHeader: eventId,
      });

      res.json({ ok: true, orderId: payment.providerOrderId });
    } catch (err) {
      next(err);
    }
  },
);

paymentsRouter.get('/payments/order/:orderId', requireAuth, async (req, res, next) => {
  try {
    const prisma = getPrisma();
    const user = req.authUser!;
    const orderId = String(req.params.orderId);

    const payment = await prisma.payment.findUnique({
      where: { providerOrderId: orderId },
      include: { plan: { select: { code: true, name: true, priceInrPaise: true, currency: true } } },
    });

    if (!payment || payment.userId !== user.id) {
      throw notFound('Payment order not found');
    }

    res.json({ payment });
  } catch (err) {
    next(err);
  }
});

paymentsRouter.get('/payments/history', requireAuth, async (req, res, next) => {
  try {
    const prisma = getPrisma();
    const user = req.authUser!;

    const payments = await prisma.payment.findMany({
      where: { userId: user.id },
      orderBy: { createdAt: 'desc' },
      include: {
        plan: { select: { code: true, name: true } },
      },
    });

    res.json({ payments });
  } catch (err) {
    next(err);
  }
});

paymentsRouter.get('/subscriptions/current', requireAuth, async (req, res, next) => {
  try {
    const prisma = getPrisma();
    const entitlements = await getUserEntitlements(prisma, req.authUser!.id);
    res.json({ subscription: entitlements });
  } catch (err) {
    next(err);
  }
});

paymentsRouter.post('/subscriptions/cancel', requireAuth, requireCsrf, async (req, res, next) => {
  try {
    const prisma = getPrisma();
    const user = req.authUser!;

    const active = await prisma.userSubscription.findFirst({
      where: { userId: user.id, status: 'ACTIVE' },
      orderBy: { createdAt: 'desc' },
      include: { plan: true },
    });

    if (!active || active.plan.code === 'FREE') {
      throw badRequest('No active paid subscription to cancel');
    }

    const updated = await prisma.userSubscription.update({
      where: { id: active.id },
      data: {
        cancelAtPeriodEnd: true,
        cancelledAt: new Date(),
      },
    });

    res.json({ ok: true, subscription: updated });
  } catch (err) {
    next(err);
  }
});

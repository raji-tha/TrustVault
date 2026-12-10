import crypto from 'node:crypto';
import express, { Router, type Request, type Response, type NextFunction } from 'express';
import { PlanCode } from '@prisma/client';
import { z } from 'zod';
import { getAllowedOrigins, getEnv } from '../config/env.js';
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

function verifyStripeSignatureHeader(rawBody: Buffer, sigHeader: string, secret: string): boolean {
  const parts = sigHeader.split(',').map((p) => p.trim());
  const timestampStr = parts.find((p) => p.startsWith('t='))?.slice(2);
  const v1Sigs = parts.filter((p) => p.startsWith('v1=')).map((p) => p.slice(3));

  if (!timestampStr || v1Sigs.length === 0) return false;
  const timestampSec = Number(timestampStr);
  if (!Number.isFinite(timestampSec)) return false;

  // Reject stale webhook timestamps (> 5 minutes) to prevent replay outside window
  const nowSec = Math.floor(Date.now() / 1000);
  if (Math.abs(nowSec - timestampSec) > 300) return false;

  const signedPayload = `${timestampStr}.${rawBody.toString('utf8')}`;
  const expected = hmacSha256Hex(secret, signedPayload);
  return v1Sigs.some((sig) => timingSafeEqualHex(expected, sig));
}

async function createStripeCheckoutSession(params: {
  amountInrPaise: number;
  currency: string;
  planName: string;
  planCode: string;
  userId: string;
  userEmail: string;
  receiptNumber: string;
}): Promise<{ id: string; url: string }> {
  const env = getEnv();
  if (!env.STRIPE_SECRET_KEY) {
    throw badRequest('Stripe API secret key is not configured');
  }

  const origin = getAllowedOrigins()[0] || 'http://localhost:5173';
  const form = new URLSearchParams({
    mode: 'payment',
    success_url: `${origin}/payments/result?orderId={CHECKOUT_SESSION_ID}`,
    cancel_url: `${origin}/payments/result?orderId={CHECKOUT_SESSION_ID}&cancelled=true`,
    customer_email: params.userEmail,
    'line_items[0][price_data][currency]': params.currency.toLowerCase(),
    'line_items[0][price_data][product_data][name]': `TrustVault ${params.planName}`,
    'line_items[0][price_data][unit_amount]': String(params.amountInrPaise),
    'line_items[0][quantity]': '1',
    'metadata[userId]': params.userId,
    'metadata[planCode]': params.planCode,
    'metadata[receiptNumber]': params.receiptNumber,
  });

  const response = await fetch('https://api.stripe.com/v1/checkout/sessions', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${env.STRIPE_SECRET_KEY}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: form.toString(),
  });

  if (!response.ok) {
    throw badRequest('Unable to create Stripe Checkout session', 'PROVIDER_ERROR');
  }

  const json = (await response.json()) as { id: string; url: string | null };
  if (!json.id || !json.url) {
    throw badRequest('Stripe returned an incomplete checkout session', 'PROVIDER_ERROR');
  }
  return { id: json.id, url: json.url };
}

async function fetchStripeCheckoutSession(sessionId: string): Promise<{
  id: string;
  payment_status: string;
  amount_total: number | null;
  payment_intent?: string | null;
} | null> {
  const env = getEnv();
  if (!env.STRIPE_SECRET_KEY || process.env.NODE_ENV === 'test') return null;

  const response = await fetch(
    `https://api.stripe.com/v1/checkout/sessions/${encodeURIComponent(sessionId)}`,
    {
      headers: { Authorization: `Bearer ${env.STRIPE_SECRET_KEY}` },
    },
  );
  if (!response.ok) return null;
  return (await response.json()) as {
    id: string;
    payment_status: string;
    amount_total: number | null;
    payment_intent?: string | null;
  };
}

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

  return (await response.json()) as { id: string };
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

async function applyPaymentTransition(params: {
  provider: 'stripe' | 'razorpay';
  eventId: string;
  eventType: string;
  payloadHash: string;
  providerOrderId: string;
  providerPaymentId?: string | null;
  amountInrPaise?: number;
  outcome: 'SUCCESS' | 'FAILED' | 'CANCELLED' | 'IGNORE';
  failureReason?: string;
}): Promise<{ duplicate: boolean; eventType: string; paymentId?: string }> {
  const prisma = getPrisma();

  const result = await prisma.$transaction(async (tx) => {
    const existingEvent = await tx.webhookEvent.findUnique({
      where: { providerEventId: params.eventId },
    });

    if (existingEvent) {
      return {
        duplicate: true,
        eventType: params.eventType,
        paymentId: undefined,
        notification: null,
        userId: null,
      };
    }

    await tx.webhookEvent.create({
      data: {
        provider: params.provider,
        providerEventId: params.eventId,
        eventType: params.eventType,
        payloadHash: params.payloadHash,
        status: 'PROCESSED',
      },
    });

    if (params.outcome === 'IGNORE') {
      return {
        duplicate: false,
        eventType: params.eventType,
        paymentId: undefined,
        notification: null,
        userId: null,
      };
    }

    const payment = await tx.payment.findUnique({
      where: { providerOrderId: params.providerOrderId },
      include: {
        plan: true,
        user: { select: { id: true, email: true, name: true, notifyOnPayment: true } },
      },
    });

    if (!payment) {
      throw notFound('Payment order not found');
    }

    if (params.outcome === 'SUCCESS') {
      if (params.amountInrPaise !== undefined && params.amountInrPaise !== payment.amountInrPaise) {
        throw badRequest('Payment amount mismatch', 'AMOUNT_MISMATCH');
      }

      if (payment.status === 'CAPTURED') {
        return {
          duplicate: true,
          eventType: params.eventType,
          paymentId: payment.id,
          notification: null,
          userId: null,
        };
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
          providerPaymentId:
            params.providerPaymentId || `pay_${crypto.randomUUID().slice(0, 12)}`,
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
          provider: params.provider,
          planCode: payment.plan.code,
          amountInrPaise: payment.amountInrPaise,
          providerOrderId: params.providerOrderId,
          providerPaymentId: params.providerPaymentId || null,
          eventId: params.eventId,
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
        eventType: params.eventType,
        paymentId: payment.id,
        notification: notif,
        userId: payment.userId,
      };
    }

    // FAILED or CANCELLED
    const nextStatus = params.outcome === 'CANCELLED' ? 'CANCELLED' : 'FAILED';
    const reason =
      params.failureReason ||
      (nextStatus === 'CANCELLED' ? 'Checkout cancelled by user' : 'Payment declined by provider');

    await tx.payment.update({
      where: { id: payment.id },
      data: {
        status: nextStatus,
        providerPaymentId: params.providerPaymentId || null,
        failureReason: reason,
      },
    });

    await appendAuditLog(tx, {
      actorId: payment.userId,
      actorEmailSnapshot: payment.user.email,
      action: 'PAYMENT_FAILED',
      metadata: {
        paymentId: payment.id,
        provider: params.provider,
        planCode: payment.plan.code,
        amountInrPaise: payment.amountInrPaise,
        providerOrderId: params.providerOrderId,
        status: nextStatus,
        reason,
        eventId: params.eventId,
      },
      idempotencyKey: `pay_failed:${payment.id}:${params.eventId}`,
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
      eventType: params.eventType,
      paymentId: payment.id,
      notification: notif,
      userId: payment.userId,
    };
  });

  if (result.notification) {
    pushNotificationRealtime(result.notification);
  }
  if (result.userId && params.outcome === 'SUCCESS') {
    realtimeHub.emitToUser(result.userId, 'subscription:updated', { paymentId: result.paymentId });
  }

  return {
    duplicate: result.duplicate,
    eventType: result.eventType,
    paymentId: result.paymentId,
  };
}

export async function processVerifiedWebhookPayload(params: {
  rawBody: Buffer;
  razorpaySignature?: string;
  stripeSignature?: string;
  eventIdHeader?: string;
}): Promise<{ duplicate: boolean; eventType: string; paymentId?: string }> {
  const env = getEnv();
  const payloadHash = sha256Hex(params.rawBody);

  // Stripe webhook path
  if (params.stripeSignature) {
    if (!env.STRIPE_WEBHOOK_SECRET) {
      throw unauthorized('Stripe webhook secret is not configured', 'INVALID_WEBHOOK_SIGNATURE');
    }
    const valid = verifyStripeSignatureHeader(
      params.rawBody,
      params.stripeSignature,
      env.STRIPE_WEBHOOK_SECRET,
    );
    if (!valid) {
      throw unauthorized('Invalid Stripe webhook signature', 'INVALID_WEBHOOK_SIGNATURE');
    }

    let stripeEvent: {
      id?: string;
      type?: string;
      data?: {
        object?: {
          id?: string;
          payment_status?: string;
          amount_total?: number;
          payment_intent?: string | null;
          last_payment_error?: { message?: string };
        };
      };
    };
    try {
      stripeEvent = JSON.parse(params.rawBody.toString('utf8'));
    } catch {
      throw badRequest('Invalid webhook JSON payload');
    }

    const eventId = stripeEvent.id;
    const eventType = stripeEvent.type || '';
    const obj = stripeEvent.data?.object;
    const sessionId = obj?.id;

    if (!eventId || !eventType || !sessionId) {
      throw badRequest('Malformed Stripe webhook payload', 'MALFORMED_WEBHOOK');
    }

    if (eventType === 'checkout.session.completed' && obj?.payment_status === 'paid') {
      const verified = await fetchStripeCheckoutSession(sessionId);
      if (verified && (verified.payment_status !== 'paid' || verified.id !== sessionId)) {
        throw badRequest('Server-side Stripe verification failed', 'PROVIDER_MISMATCH');
      }
      return applyPaymentTransition({
        provider: 'stripe',
        eventId,
        eventType,
        payloadHash,
        providerOrderId: sessionId,
        providerPaymentId: obj.payment_intent ?? verified?.payment_intent ?? null,
        amountInrPaise: verified?.amount_total ?? obj.amount_total ?? undefined,
        outcome: 'SUCCESS',
      });
    }

    if (
      eventType === 'checkout.session.async_payment_failed' ||
      eventType === 'checkout.session.expired'
    ) {
      return applyPaymentTransition({
        provider: 'stripe',
        eventId,
        eventType,
        payloadHash,
        providerOrderId: sessionId,
        providerPaymentId: obj?.payment_intent ?? null,
        outcome: eventType === 'checkout.session.expired' ? 'CANCELLED' : 'FAILED',
        failureReason:
          eventType === 'checkout.session.expired'
            ? 'Checkout session expired'
            : 'Async payment failed',
      });
    }

    return applyPaymentTransition({
      provider: 'stripe',
      eventId,
      eventType,
      payloadHash,
      providerOrderId: sessionId,
      outcome: 'IGNORE',
    });
  }

  // Razorpay / local_sandbox webhook path
  if (!params.razorpaySignature) {
    throw unauthorized('Missing webhook signature', 'INVALID_WEBHOOK_SIGNATURE');
  }

  const expectedSig = hmacSha256Hex(env.RAZORPAY_WEBHOOK_SECRET, params.rawBody);
  if (!timingSafeEqualHex(expectedSig, params.razorpaySignature)) {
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

  if (eventType === 'payment.captured' || eventType === 'order.paid') {
    return applyPaymentTransition({
      provider: 'razorpay',
      eventId,
      eventType,
      payloadHash,
      providerOrderId,
      providerPaymentId: providerPaymentId || null,
      amountInrPaise: paymentEntity?.amount,
      outcome: 'SUCCESS',
    });
  }

  if (eventType === 'payment.failed' || eventType === 'payment.cancelled') {
    return applyPaymentTransition({
      provider: 'razorpay',
      eventId,
      eventType,
      payloadHash,
      providerOrderId,
      providerPaymentId: providerPaymentId || null,
      outcome: eventType === 'payment.cancelled' ? 'CANCELLED' : 'FAILED',
      failureReason: paymentEntity?.error_description,
    });
  }

  return applyPaymentTransition({
    provider: 'razorpay',
    eventId,
    eventType,
    payloadHash,
    providerOrderId,
    outcome: 'IGNORE',
  });
}

// Mounted with raw body parser specifically for HMAC webhook verification
export const webhookHandler = [
  express.raw({ type: 'application/json' }),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const rawBody = Buffer.isBuffer(req.body)
        ? req.body
        : Buffer.from(JSON.stringify(req.body ?? {}));

      const result = await processVerifiedWebhookPayload({
        rawBody,
        stripeSignature: req.header('stripe-signature') || undefined,
        razorpaySignature: req.header('x-razorpay-signature') || undefined,
        eventIdHeader: req.header('x-razorpay-event-id') || undefined,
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

      let provider: 'stripe' | 'razorpay' = 'razorpay';
      let providerOrderId: string;
      let checkoutUrl: string;

      if (env.PAYMENT_MODE === 'stripe') {
        provider = 'stripe';
        const session = await createStripeCheckoutSession({
          amountInrPaise: plan.priceInrPaise,
          currency: plan.currency,
          planName: plan.name,
          planCode: plan.code,
          userId: user.id,
          userEmail: user.email,
          receiptNumber,
        });
        providerOrderId = session.id;
        checkoutUrl = session.url;
      } else if (env.PAYMENT_MODE === 'razorpay') {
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
            provider,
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
            provider,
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
        razorpaySignature: signature,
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

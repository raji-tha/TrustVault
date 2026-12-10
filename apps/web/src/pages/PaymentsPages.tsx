import { useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Check, CheckCircle2, CreditCard, Receipt, ShieldCheck, XCircle } from 'lucide-react';
import { api, extractErrorMessage, formatBytes, formatInrFromPaise } from '../lib/api';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import {
  Button,
  ConfirmDialog,
  DataTable,
  EmptyState,
  ErrorState,
  PlanBadge,
  Skeleton,
} from '../components/ui';

interface PlanRow {
  id: string;
  code: 'FREE' | 'PRO' | 'BUSINESS';
  name: string;
  description: string;
  priceInrPaise: number;
  currency: string;
  billingPeriodDays: number;
  maxStorageBytes: number;
  maxFileSizeBytes: number;
  features: string[];
}

declare global {
  interface Window {
    Razorpay?: new (options: Record<string, unknown>) => { open: () => void };
  }
}

function loadRazorpayScript(): Promise<boolean> {
  if (window.Razorpay) return Promise.resolve(true);
  return new Promise((resolve) => {
    const script = document.createElement('script');
    script.src = 'https://checkout.razorpay.com/v1/checkout.js';
    script.async = true;
    script.onload = () => resolve(true);
    script.onerror = () => resolve(false);
    document.body.appendChild(script);
  });
}

export function SubscriptionPlansPage() {
  const { entitlements, refreshMe } = useAuth();
  const { pushToast } = useToast();
  const navigate = useNavigate();
  const [cancelModal, setCancelModal] = useState(false);

  const plansQuery = useQuery({
    queryKey: ['plans'],
    queryFn: async () => {
      const res = await api.get('/api/plans');
      return res.data.plans as PlanRow[];
    },
  });

  const checkoutMutation = useMutation({
    mutationFn: async (planCode: 'PRO' | 'BUSINESS') => {
      const res = await api.post('/api/payments/checkout', { planCode });
      return res.data as {
        payment: { providerOrderId: string; amountInrPaise: number; currency: string };
        plan: { name: string };
        mode: 'stripe' | 'razorpay' | 'local_sandbox';
        razorpayKeyId: string | null;
        checkoutUrl: string;
      };
    },
    onSuccess: async (data) => {
      if (data.mode === 'stripe' && data.checkoutUrl) {
        window.location.href = data.checkoutUrl;
        return;
      }
      if (data.mode === 'local_sandbox' && data.checkoutUrl) {
        navigate(data.checkoutUrl);
        return;
      }
      if (data.mode === 'razorpay' && data.razorpayKeyId) {
        const loaded = await loadRazorpayScript();
        if (loaded && window.Razorpay) {
          const rzp = new window.Razorpay({
            key: data.razorpayKeyId,
            amount: data.payment.amountInrPaise,
            currency: data.payment.currency,
            name: 'TrustVault',
            description: `${data.plan.name} Subscription`,
            order_id: data.payment.providerOrderId,
            handler: () => {
              navigate(`/payments/result?orderId=${encodeURIComponent(data.payment.providerOrderId)}`);
            },
            modal: {
              ondismiss: () => {
                navigate(`/payments/result?orderId=${encodeURIComponent(data.payment.providerOrderId)}`);
              },
            },
          });
          rzp.open();
          return;
        }
      }
      navigate(`/payments/result?orderId=${encodeURIComponent(data.payment.providerOrderId)}`);
    },
    onError: (err) => {
      pushToast({ title: 'Checkout failed', message: extractErrorMessage(err), variant: 'error' });
    },
  });

  const cancelMutation = useMutation({
    mutationFn: async () => {
      await api.post('/api/subscriptions/cancel');
    },
    onSuccess: async () => {
      setCancelModal(false);
      await refreshMe();
      pushToast({
        title: 'Auto-renewal cancelled',
        message: 'Your current benefits stay active until the end of the billing period.',
        variant: 'info',
      });
    },
    onError: (err) => {
      pushToast({ title: 'Cancel failed', message: extractErrorMessage(err), variant: 'error' });
    },
  });

  if (plansQuery.isLoading) {
    return <Skeleton className="h-80" />;
  }
  if (plansQuery.isError) {
    return <ErrorState message={extractErrorMessage(plansQuery.error)} onRetry={() => plansQuery.refetch()} />;
  }

  const currentCode = entitlements?.plan.code || 'FREE';

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-ink-900">Subscription Plans</h1>
          <p className="text-sm text-ink-500 mt-0.5">
            Prices are calculated strictly by the backend and verified via signed webhooks before activation.
          </p>
        </div>
        {currentCode !== 'FREE' && !entitlements?.cancelAtPeriodEnd && (
          <Button variant="secondary" onClick={() => setCancelModal(true)}>
            Cancel Paid Renewal
          </Button>
        )}
      </div>

      <div className="grid md:grid-cols-3 gap-6">
        {(plansQuery.data || []).map((plan) => {
          const isCurrent = plan.code === currentCode;
          return (
            <div
              key={plan.id}
              className={`vault-card p-6 flex flex-col justify-between ${
                isCurrent ? 'border-2 border-primary-600' : ''
              }`}
            >
              <div>
                <div className="flex items-center justify-between mb-3">
                  <h2 className="text-lg font-semibold text-ink-900">{plan.name}</h2>
                  <PlanBadge code={plan.code} />
                </div>
                <p className="text-sm text-ink-500 mb-4">{plan.description}</p>
                <div className="text-3xl font-bold text-ink-900 mb-1">
                  {plan.priceInrPaise === 0 ? '₹0' : formatInrFromPaise(plan.priceInrPaise)}
                  <span className="text-sm font-normal text-ink-500"> / {plan.billingPeriodDays}d</span>
                </div>
                <p className="text-xs text-ink-500 mb-5">
                  {formatBytes(plan.maxStorageBytes)} vault • Max {formatBytes(plan.maxFileSizeBytes)}/file
                </p>
                <ul className="space-y-2 text-sm text-ink-900 mb-6">
                  {plan.features.map((f) => (
                    <li key={f} className="flex items-start gap-2">
                      <Check className="w-4 h-4 text-primary-600 shrink-0 mt-0.5" />
                      <span>{f}</span>
                    </li>
                  ))}
                </ul>
              </div>

              {isCurrent ? (
                <Button variant="secondary" disabled className="w-full">
                  Current Active Plan
                </Button>
              ) : plan.code === 'FREE' ? (
                <Button variant="ghost" disabled className="w-full">
                  Default Base Tier
                </Button>
              ) : (
                <Button
                  variant={plan.code === 'PRO' ? 'accent' : 'primary'}
                  className="w-full"
                  loading={checkoutMutation.isPending}
                  onClick={() => checkoutMutation.mutate(plan.code as 'PRO' | 'BUSINESS')}
                >
                  <CreditCard className="w-4 h-4" />
                  Choose {plan.name}
                </Button>
              )}
            </div>
          );
        })}
      </div>

      <ConfirmDialog
        open={cancelModal}
        onClose={() => setCancelModal(false)}
        onConfirm={() => cancelMutation.mutate()}
        loading={cancelMutation.isPending}
        title="Cancel subscription renewal?"
        message="Your account will remain on your paid tier until the end of the current billing period, then revert to the Free Vault tier."
        confirmLabel="Cancel Renewal"
      />
    </div>
  );
}

export function SandboxCheckoutPage() {
  const { orderId } = useParams<{ orderId: string }>();
  const navigate = useNavigate();
  const { pushToast } = useToast();

  const orderQuery = useQuery({
    queryKey: ['payment-order', orderId],
    queryFn: async () => {
      const res = await api.get(`/api/payments/order/${orderId}`);
      return res.data.payment as {
        providerOrderId: string;
        amountInrPaise: number;
        receiptNumber: string;
        plan: { name: string; code: string };
      };
    },
    enabled: Boolean(orderId),
  });

  const completeMutation = useMutation({
    mutationFn: async (outcome: 'success' | 'failed' | 'cancelled') => {
      await api.post('/api/payments/sandbox/complete', {
        providerOrderId: orderId,
        outcome,
      });
    },
    onSuccess: () => {
      navigate(`/payments/result?orderId=${encodeURIComponent(orderId || '')}`);
    },
    onError: (err) => {
      pushToast({ title: 'Webhook simulation failed', message: extractErrorMessage(err), variant: 'error' });
    },
  });

  if (orderQuery.isLoading) return <Skeleton className="h-64 max-w-lg mx-auto" />;
  if (orderQuery.isError || !orderQuery.data) {
    return <ErrorState message={extractErrorMessage(orderQuery.error, 'Order not found')} />;
  }

  const order = orderQuery.data;

  return (
    <div className="max-w-lg mx-auto vault-card p-6 space-y-5">
      <div className="flex items-center justify-between border-b border-line pb-4">
        <div className="flex items-center gap-2 font-bold text-primary-900">
          <ShieldCheck className="w-5 h-5 text-primary-600" />
          <span>Razorpay Sandbox Checkout</span>
        </div>
        <span className="px-2.5 py-0.5 rounded-full text-xs font-bold bg-accent-400 text-primary-900">
          TEST MODE
        </span>
      </div>

      <div className="space-y-2 text-sm">
        <div className="flex justify-between">
          <span className="text-ink-500">Plan</span>
          <span className="font-semibold text-ink-900">{order.plan.name}</span>
        </div>
        <div className="flex justify-between">
          <span className="text-ink-500">Order ID</span>
          <span className="font-mono text-xs">{order.providerOrderId}</span>
        </div>
        <div className="flex justify-between">
          <span className="text-ink-500">Receipt</span>
          <span className="font-mono text-xs">{order.receiptNumber}</span>
        </div>
        <div className="flex justify-between pt-2 border-t border-line text-base">
          <span className="font-semibold">Total Amount</span>
          <span className="font-bold text-primary-700">
            {formatInrFromPaise(order.amountInrPaise)}
          </span>
        </div>
      </div>

      <p className="text-xs text-ink-500 bg-primary-50 p-3 rounded-[8px]">
        In local sandbox mode, each action dispatches an HMAC-SHA256 signed webhook to{' '}
        <code>/api/payments/webhook</code> and redirects to the status polling page.
      </p>

      <div className="space-y-2.5">
        <Button
          variant="primary"
          className="w-full"
          loading={completeMutation.isPending}
          onClick={() => completeMutation.mutate('success')}
        >
          Complete Payment (Simulate Captured Webhook)
        </Button>
        <Button
          variant="danger"
          className="w-full"
          loading={completeMutation.isPending}
          onClick={() => completeMutation.mutate('failed')}
        >
          Simulate Failed Payment
        </Button>
        <Button
          variant="secondary"
          className="w-full"
          loading={completeMutation.isPending}
          onClick={() => completeMutation.mutate('cancelled')}
        >
          Cancel Checkout
        </Button>
      </div>
    </div>
  );
}

export function PaymentResultPage() {
  const [searchParams] = useSearchParams();
  const orderId = searchParams.get('orderId') || '';
  const cancelledOnRedirect = searchParams.get('cancelled') === 'true';
  const { refreshMe } = useAuth();

  const pollQuery = useQuery({
    queryKey: ['payment-result', orderId],
    queryFn: async () => {
      const res = await api.get(`/api/payments/order/${orderId}`);
      const payment = res.data.payment as {
        status: 'CREATED' | 'AUTHORIZED' | 'CAPTURED' | 'FAILED' | 'CANCELLED';
        amountInrPaise: number;
        receiptNumber: string;
        failureReason: string | null;
        plan: { name: string; code: string };
      };
      if (payment.status === 'CAPTURED') {
        await refreshMe();
      }
      return payment;
    },
    enabled: Boolean(orderId),
    refetchInterval: (query) => {
      if (cancelledOnRedirect) return false;
      const status = query.state.data?.status;
      return status === 'CREATED' || status === 'AUTHORIZED' ? 1500 : false;
    },
  });

  if (!orderId) {
    return <ErrorState message="Missing payment order ID." />;
  }

  if (pollQuery.isLoading) {
    return <Skeleton className="h-56 max-w-lg mx-auto" />;
  }

  if (pollQuery.isError || !pollQuery.data) {
    return <ErrorState message={extractErrorMessage(pollQuery.error)} />;
  }

  const payment = pollQuery.data;

  return (
    <div className="max-w-lg mx-auto vault-card p-6 text-center space-y-4">
      {payment.status === 'CAPTURED' ? (
        <>
          <CheckCircle2 className="w-12 h-12 text-success mx-auto" />
          <h1 className="text-xl font-bold text-ink-900">Payment Verified & Plan Activated</h1>
          <p className="text-sm text-ink-500">
            Receipt <strong>{payment.receiptNumber}</strong> for {payment.plan.name} (
            {formatInrFromPaise(payment.amountInrPaise)}) has been confirmed via webhook.
          </p>
        </>
      ) : payment.status === 'FAILED' || payment.status === 'CANCELLED' || cancelledOnRedirect ? (
        <>
          <XCircle className="w-12 h-12 text-danger mx-auto" />
          <h1 className="text-xl font-bold text-ink-900">
            {payment.status === 'CANCELLED' || cancelledOnRedirect
              ? 'Checkout Cancelled'
              : 'Payment Failed'}
          </h1>
          <p className="text-sm text-ink-500">
            {payment.failureReason || 'Your subscription plan was not modified.'}
          </p>
        </>
      ) : (
        <>
          <div className="w-10 h-10 border-4 border-primary-600 border-t-transparent rounded-full animate-spin mx-auto" />
          <h1 className="text-xl font-bold text-ink-900">Confirming Webhook Status...</h1>
          <p className="text-sm text-ink-500">
            Waiting for verified webhook confirmation from the payment gateway.
          </p>
        </>
      )}

      <div className="flex justify-center gap-3 pt-2">
        <Link to="/plans">
          <Button variant="secondary">Back to Plans</Button>
        </Link>
        <Link to="/payments/history">
          <Button variant="primary">Payment History</Button>
        </Link>
      </div>
    </div>
  );
}

interface PaymentHistoryRow {
  id: string;
  receiptNumber: string;
  providerOrderId: string;
  amountInrPaise: number;
  status: string;
  failureReason: string | null;
  receiptUrl: string | null;
  createdAt: string;
  plan: { code: string; name: string };
}

export function PaymentHistoryPage() {
  const query = useQuery({
    queryKey: ['payments-history'],
    queryFn: async () => {
      const res = await api.get('/api/payments/history');
      return res.data.payments as PaymentHistoryRow[];
    },
  });

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-ink-900">Payment History</h1>
          <p className="text-sm text-ink-500 mt-0.5">
            Every payment attempt, webhook confirmation status, and receipt reference.
          </p>
        </div>
        <Link to="/plans">
          <Button variant="primary">Manage Plan</Button>
        </Link>
      </div>

      {query.isLoading ? (
        <Skeleton className="h-48" />
      ) : query.isError ? (
        <ErrorState message={extractErrorMessage(query.error)} onRetry={() => query.refetch()} />
      ) : (query.data || []).length === 0 ? (
        <EmptyState
          icon={<Receipt className="w-6 h-6" />}
          title="No payment transactions yet"
          description="Upgrade to Pro or Business to see receipts and verified webhook transactions here."
          action={
            <Link to="/plans">
              <Button variant="accent">View Plans</Button>
            </Link>
          }
        />
      ) : (
        <DataTable
          rows={query.data!}
          keyExtractor={(p) => p.id}
          columns={[
            {
              key: 'receipt',
              header: 'Receipt #',
              render: (p) => <span className="font-mono text-xs">{p.receiptNumber}</span>,
            },
            {
              key: 'plan',
              header: 'Plan',
              render: (p) => <span className="font-semibold">{p.plan.name}</span>,
            },
            {
              key: 'amount',
              header: 'Amount',
              render: (p) => <span>{formatInrFromPaise(p.amountInrPaise)}</span>,
            },
            {
              key: 'status',
              header: 'Status',
              render: (p) => (
                <span
                  className={`inline-block px-2.5 py-0.5 rounded-full text-xs font-semibold ${
                    p.status === 'CAPTURED'
                      ? 'bg-green-100 text-success'
                      : p.status === 'FAILED' || p.status === 'CANCELLED'
                        ? 'bg-red-100 text-danger'
                        : 'bg-accent-50 text-primary-900'
                  }`}
                >
                  {p.status}
                </span>
              ),
            },
            {
              key: 'date',
              header: 'Date',
              render: (p) => (
                <span className="text-xs text-ink-500">
                  {new Date(p.createdAt).toLocaleString()}
                </span>
              ),
            },
            {
              key: 'details',
              header: 'Receipt / Notes',
              render: (p) =>
                p.receiptUrl ? (
                  <span className="text-xs font-medium text-primary-600">
                    Verified ({p.receiptNumber})
                  </span>
                ) : (
                  <span className="text-xs text-ink-500">{p.failureReason || 'Pending'}</span>
                ),
            },
          ]}
        />
      )}
    </div>
  );
}

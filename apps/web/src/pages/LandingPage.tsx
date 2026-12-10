import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import {
  ArrowRight,
  Check,
  FileCheck2,
  KeyRound,
  Lock,
  ShieldCheck,
  Sparkles,
  Zap,
} from 'lucide-react';
import { api, formatBytes, formatInrFromPaise } from '../lib/api';
import { Button, PlanBadge } from '../components/ui';
import { useAuth } from '../context/AuthContext';

interface PublicPlan {
  id: string;
  code: 'FREE' | 'PRO' | 'BUSINESS';
  name: string;
  description: string;
  priceInrPaise: number;
  maxStorageBytes: number;
  maxFileSizeBytes: number;
  features: string[];
}

export function LandingPage() {
  const { user } = useAuth();
  const plansQuery = useQuery({
    queryKey: ['public-plans'],
    queryFn: async () => {
      const res = await api.get('/api/plans');
      return res.data.plans as PublicPlan[];
    },
  });

  const features = [
    {
      icon: Lock,
      title: 'Private by Default',
      desc: 'Documents live in private S3-compatible storage with random keys and zero public URLs. Every byte streams through backend authorization.',
    },
    {
      icon: KeyRound,
      title: 'VIEW vs DOWNLOAD Enforcement',
      desc: 'Grant view-only or downloadable access per recipient with optional expiration dates, enforced strictly at the API boundary.',
    },
    {
      icon: Zap,
      title: 'Instant Revocation',
      desc: 'Revoke access in one click. Every subsequent request fails immediately and online recipients see access disappear live.',
    },
    {
      icon: ShieldCheck,
      title: 'Tamper-Evident Audit Chain',
      desc: 'Every action is recorded in an append-only, SHA-256 hash-chained PostgreSQL ledger protected by restricted DB roles and triggers.',
    },
    {
      icon: FileCheck2,
      title: 'Magic-Byte Upload Verification',
      desc: 'Uploads are verified by binary file signatures—not just extensions—blocking renamed executables and spoofed MIME types.',
    },
    {
      icon: Sparkles,
      title: 'Verified Billing & Entitlements',
      desc: 'Server-calculated plan pricing, HMAC-verified webhooks, and idempotent subscription activation separate from document ACLs.',
    },
  ];

  return (
    <div className="min-h-screen bg-white text-ink-900 flex flex-col">
      {/* Top Navbar */}
      <header className="bg-primary-900 text-white border-b border-white/10">
        <div className="max-w-[1200px] mx-auto px-4 sm:px-6 h-16 flex items-center justify-between">
          <Link to="/" className="flex items-center gap-2.5 font-bold text-lg text-white">
            <span className="w-8 h-8 rounded-[8px] bg-accent-400 text-primary-900 flex items-center justify-center">
              <ShieldCheck className="w-5 h-5" />
            </span>
            <span>TrustVault</span>
          </Link>

          <div className="flex items-center gap-3">
            {user ? (
              <Link to="/dashboard">
                <Button variant="accent" size="sm">
                  Open Vault
                  <ArrowRight className="w-4 h-4" />
                </Button>
              </Link>
            ) : (
              <>
                <Link
                  to="/login"
                  className="text-sm font-semibold text-primary-100 hover:text-white px-3 py-1.5"
                >
                  Log in
                </Link>
                <Link to="/register">
                  <Button variant="accent" size="sm">
                    Create Free Vault
                  </Button>
                </Link>
              </>
            )}
          </div>
        </div>
      </header>

      {/* Deep Purple Hero */}
      <section
        className="text-white py-16 sm:py-24 px-4 sm:px-6"
        style={{
          background: 'linear-gradient(135deg, #2E1065 0%, #5B21B6 55%, #6D28D9 100%)',
        }}
      >
        <div className="max-w-[1200px] mx-auto grid lg:grid-cols-12 gap-10 items-center">
          <div className="lg:col-span-7 space-y-6">
            <span className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-accent-400 text-primary-900 text-xs font-bold tracking-wide uppercase">
              Zero-Trust Document Sharing
            </span>
            <h1 className="text-3xl sm:text-5xl font-bold leading-tight tracking-tight">
              Share confidential files with instant revocation and cryptographic audit proof.
            </h1>
            <p className="text-base sm:text-lg text-primary-100 max-w-2xl leading-relaxed">
              Every document stays private by default—never exposed via public links. Enforce VIEW vs
              DOWNLOAD permissions per user, revoke access in real time, and verify an unbroken
              SHA-256 audit chain.
            </p>
            <div className="flex flex-wrap items-center gap-4 pt-2">
              <Link to={user ? '/dashboard' : '/register'}>
                <Button variant="accent" size="lg">
                  {user ? 'Go to Dashboard' : 'Start Free Vault'}
                  <ArrowRight className="w-4 h-4" />
                </Button>
              </Link>
              <a href="#plans">
                <Button
                  variant="secondary"
                  size="lg"
                  className="!bg-white/10 !text-white !border-white/25 hover:!bg-white/20"
                >
                  Compare Plans
                </Button>
              </a>
            </div>
          </div>

          <div className="lg:col-span-5">
            <div className="rounded-[12px] bg-white text-ink-900 p-6 shadow-2xl border border-primary-100 space-y-4">
              <div className="flex items-center justify-between border-b border-line pb-3">
                <span className="text-sm font-semibold">Security Guarantees</span>
                <span className="px-2.5 py-0.5 rounded-full text-xs font-bold bg-accent-400 text-primary-900">
                  VERIFIED
                </span>
              </div>
              <ul className="space-y-3 text-sm">
                <li className="flex items-center gap-2.5">
                  <Check className="w-4 h-4 text-success shrink-0" />
                  <span>PostgreSQL server-side sessions + CSRF protection</span>
                </li>
                <li className="flex items-center gap-2.5">
                  <Check className="w-4 h-4 text-success shrink-0" />
                  <span>Private S3-compatible bucket with random keys</span>
                </li>
                <li className="flex items-center gap-2.5">
                  <Check className="w-4 h-4 text-success shrink-0" />
                  <span>Append-only hash-chained AuditLog with DB triggers</span>
                </li>
                <li className="flex items-center gap-2.5">
                  <Check className="w-4 h-4 text-success shrink-0" />
                  <span>Signed webhook verification & idempotent billing</span>
                </li>
              </ul>
            </div>
          </div>
        </div>
      </section>

      {/* Feature Grid */}
      <section className="py-16 px-4 sm:px-6 bg-bg">
        <div className="max-w-[1200px] mx-auto">
          <div className="text-center max-w-2xl mx-auto mb-12">
            <h2 className="text-2xl sm:text-3xl font-bold text-ink-900">
              Built for verifiable confidentiality
            </h2>
            <p className="text-sm sm:text-base text-ink-500 mt-2">
              Security controls are enforced on the server and persisted in PostgreSQL—never left to
              client-side UI toggles.
            </p>
          </div>

          <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-6">
            {features.map((f) => {
              const Icon = f.icon;
              return (
                <div key={f.title} className="vault-card p-6 space-y-3">
                  <div className="w-10 h-10 rounded-[8px] bg-primary-50 text-primary-600 flex items-center justify-center">
                    <Icon className="w-5 h-5" />
                  </div>
                  <h3 className="text-base font-semibold text-ink-900">{f.title}</h3>
                  <p className="text-sm text-ink-500 leading-relaxed">{f.desc}</p>
                </div>
              );
            })}
          </div>
        </div>
      </section>

      {/* Plan Comparison */}
      <section id="plans" className="py-16 px-4 sm:px-6 bg-white">
        <div className="max-w-[1200px] mx-auto">
          <div className="text-center max-w-xl mx-auto mb-10">
            <h2 className="text-2xl sm:text-3xl font-bold text-ink-900">Transparent Plans</h2>
            <p className="text-sm text-ink-500 mt-2">
              Upgrade storage capacity anytime. All plans enforce the same strict zero-trust document
              permissions.
            </p>
          </div>

          <div className="grid md:grid-cols-3 gap-6">
            {(plansQuery.data || []).map((plan) => (
              <div
                key={plan.id}
                className={`vault-card p-6 flex flex-col justify-between ${
                  plan.code === 'PRO' ? 'border-2 border-primary-600' : ''
                }`}
              >
                <div>
                  <div className="flex items-center justify-between mb-3">
                    <h3 className="text-lg font-semibold text-ink-900">{plan.name}</h3>
                    <PlanBadge code={plan.code} />
                  </div>
                  <p className="text-sm text-ink-500 mb-4">{plan.description}</p>
                  <div className="text-3xl font-bold text-ink-900 mb-1">
                    {plan.priceInrPaise === 0 ? '₹0' : formatInrFromPaise(plan.priceInrPaise)}
                    <span className="text-sm font-normal text-ink-500"> / 30 days</span>
                  </div>
                  <p className="text-xs text-ink-500 mb-5">
                    {formatBytes(plan.maxStorageBytes)} vault storage • Up to{' '}
                    {formatBytes(plan.maxFileSizeBytes)} per file
                  </p>
                  <ul className="space-y-2.5 text-sm text-ink-900 mb-6">
                    {plan.features.map((feat) => (
                      <li key={feat} className="flex items-start gap-2">
                        <Check className="w-4 h-4 text-primary-600 shrink-0 mt-0.5" />
                        <span>{feat}</span>
                      </li>
                    ))}
                  </ul>
                </div>

                <Link to={user ? '/plans' : '/register'}>
                  <Button variant={plan.code === 'PRO' ? 'accent' : 'primary'} className="w-full">
                    {plan.code === 'FREE' ? 'Start Free' : `Choose ${plan.name}`}
                  </Button>
                </Link>
              </div>
            ))}
          </div>
        </div>
      </section>

      <footer className="mt-auto bg-primary-900 text-primary-100 py-8 px-4 sm:px-6 text-sm">
        <div className="max-w-[1200px] mx-auto flex flex-col sm:flex-row items-center justify-between gap-4">
          <div className="flex items-center gap-2 font-semibold text-white">
            <ShieldCheck className="w-4 h-4 text-accent-400" />
            <span>TrustVault</span>
          </div>
          <p className="text-xs text-primary-100">
            Confidential document sharing, instant revocation, and tamper-evident PostgreSQL auditing.
          </p>
        </div>
      </footer>
    </div>
  );
}

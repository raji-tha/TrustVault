import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { ShieldCheck } from 'lucide-react';
import { api, extractErrorMessage } from '../lib/api';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import { Button, Input } from '../components/ui';

const RegisterSchema = z.object({
  name: z.string().trim().min(2, 'Enter at least 2 characters'),
  email: z.string().trim().email('Enter a valid email address'),
  password: z
    .string()
    .min(8, 'Password must be at least 8 characters')
    .regex(/[a-z]/, 'Include a lowercase letter')
    .regex(/[A-Z]/, 'Include an uppercase letter')
    .regex(/[0-9]/, 'Include a number'),
});

type RegisterValues = z.infer<typeof RegisterSchema>;

function passwordScore(pw: string): { label: string; pct: number; color: string } {
  let score = 0;
  if (pw.length >= 8) score++;
  if (pw.length >= 12) score++;
  if (/[a-z]/.test(pw) && /[A-Z]/.test(pw)) score++;
  if (/[0-9]/.test(pw)) score++;
  if (/[^a-zA-Z0-9]/.test(pw)) score++;
  if (score <= 1) return { label: 'Weak', pct: 25, color: 'bg-danger' };
  if (score <= 3) return { label: 'Fair', pct: 55, color: 'bg-accent-400' };
  if (score === 4) return { label: 'Strong', pct: 80, color: 'bg-primary-600' };
  return { label: 'Very Strong', pct: 100, color: 'bg-success' };
}

export function RegisterPage() {
  const { setSessionPayload } = useAuth();
  const { pushToast } = useToast();
  const navigate = useNavigate();
  const [serverError, setServerError] = useState<string | null>(null);

  const {
    register,
    handleSubmit,
    watch,
    formState: { errors, isSubmitting },
  } = useForm<RegisterValues>({
    resolver: zodResolver(RegisterSchema),
  });

  const pwValue = watch('password') || '';
  const strength = passwordScore(pwValue);

  const onSubmit = async (values: RegisterValues) => {
    setServerError(null);
    try {
      const res = await api.post('/api/auth/register', values);
      setSessionPayload(res.data);
      pushToast({
        title: 'Vault created',
        message: 'Your account is active on the Free Vault plan.',
        variant: 'success',
      });
      navigate('/dashboard');
    } catch (err) {
      setServerError(extractErrorMessage(err, 'Unable to register account'));
    }
  };

  return (
    <div className="min-h-screen bg-bg flex flex-col justify-center py-10 px-4">
      <div className="max-w-md w-full mx-auto space-y-6">
        <div className="text-center">
          <Link to="/" className="inline-flex items-center gap-2 text-primary-900 font-bold text-xl">
            <span className="w-9 h-9 rounded-[8px] bg-primary-600 text-white flex items-center justify-center">
              <ShieldCheck className="w-5 h-5" />
            </span>
            <span>TrustVault</span>
          </Link>
          <h1 className="text-2xl font-bold text-ink-900 mt-4">Create your private vault</h1>
          <p className="text-sm text-ink-500 mt-1">
            Starts on the Free plan with private storage and verifiable auditing.
          </p>
        </div>

        <form onSubmit={handleSubmit(onSubmit)} className="vault-card p-6 space-y-4">
          {serverError && (
            <div role="alert" className="p-3 rounded-[8px] bg-red-50 border border-red-200 text-sm text-danger">
              {serverError}
            </div>
          )}

          <Input
            label="Full Name"
            placeholder="Alex Rivera"
            error={errors.name?.message}
            {...register('name')}
          />

          <Input
            label="Work or Personal Email"
            type="email"
            placeholder="alex@company.com"
            error={errors.email?.message}
            {...register('email')}
          />

          <div>
            <Input
              label="Password"
              type="password"
              placeholder="At least 8 characters"
              error={errors.password?.message}
              {...register('password')}
            />
            {pwValue.length > 0 && (
              <div className="mt-2">
                <div className="flex justify-between text-xs text-ink-500 mb-1">
                  <span>Password strength</span>
                  <span className="font-semibold text-ink-900">{strength.label}</span>
                </div>
                <div className="h-1.5 w-full rounded-full bg-primary-100 overflow-hidden">
                  <div
                    className={`h-full transition-all duration-200 ${strength.color}`}
                    style={{ width: `${strength.pct}%` }}
                  />
                </div>
              </div>
            )}
          </div>

          <Button type="submit" variant="primary" className="w-full" loading={isSubmitting}>
            Create Account
          </Button>
        </form>

        <p className="text-center text-sm text-ink-500">
          Already have an account?{' '}
          <Link to="/login" className="font-semibold text-primary-600 hover:text-primary-700">
            Log in
          </Link>
        </p>
      </div>
    </div>
  );
}

const LoginSchema = z.object({
  email: z.string().trim().email('Enter a valid email address'),
  password: z.string().min(1, 'Password is required'),
});

type LoginValues = z.infer<typeof LoginSchema>;

export function LoginPage() {
  const { setSessionPayload } = useAuth();
  const { pushToast } = useToast();
  const navigate = useNavigate();
  const [serverError, setServerError] = useState<string | null>(null);

  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<LoginValues>({
    resolver: zodResolver(LoginSchema),
  });

  const onSubmit = async (values: LoginValues) => {
    setServerError(null);
    try {
      const res = await api.post('/api/auth/login', values);
      setSessionPayload(res.data);
      pushToast({ title: 'Welcome back', variant: 'success' });
      navigate('/dashboard');
    } catch (err) {
      setServerError(extractErrorMessage(err, 'Invalid email or password'));
    }
  };

  return (
    <div className="min-h-screen bg-bg flex flex-col justify-center py-10 px-4">
      <div className="max-w-md w-full mx-auto space-y-6">
        <div className="text-center">
          <Link to="/" className="inline-flex items-center gap-2 text-primary-900 font-bold text-xl">
            <span className="w-9 h-9 rounded-[8px] bg-primary-600 text-white flex items-center justify-center">
              <ShieldCheck className="w-5 h-5" />
            </span>
            <span>TrustVault</span>
          </Link>
          <h1 className="text-2xl font-bold text-ink-900 mt-4">Sign in to your vault</h1>
          <p className="text-sm text-ink-500 mt-1">
            Protected by PostgreSQL session cookies and CSRF verification.
          </p>
        </div>

        <form onSubmit={handleSubmit(onSubmit)} className="vault-card p-6 space-y-4">
          {serverError && (
            <div role="alert" className="p-3 rounded-[8px] bg-red-50 border border-red-200 text-sm text-danger">
              {serverError}
            </div>
          )}

          <Input
            label="Email"
            type="email"
            placeholder="you@company.com"
            error={errors.email?.message}
            {...register('email')}
          />

          <Input
            label="Password"
            type="password"
            placeholder="Your password"
            error={errors.password?.message}
            {...register('password')}
          />

          <Button type="submit" variant="primary" className="w-full" loading={isSubmitting}>
            Sign In
          </Button>
        </form>

        <p className="text-center text-sm text-ink-500">
          New to TrustVault?{' '}
          <Link to="/register" className="font-semibold text-primary-600 hover:text-primary-700">
            Create a free account
          </Link>
        </p>
      </div>
    </div>
  );
}

import React, { useEffect, useRef } from 'react';
import {
  AlertTriangle,
  Crown,
  Download,
  Eye,
  File,
  FileImage,
  FileSpreadsheet,
  FileText,
  Shield,
  Slash,
  X,
} from 'lucide-react';

type ButtonVariant = 'primary' | 'secondary' | 'accent' | 'danger' | 'ghost';

interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: 'sm' | 'md' | 'lg';
  loading?: boolean;
}

export function Button({
  variant = 'primary',
  size = 'md',
  loading = false,
  disabled,
  className = '',
  children,
  ...rest
}: ButtonProps) {
  const base =
    'inline-flex items-center justify-center gap-2 font-semibold rounded-[8px] transition-colors duration-150 cursor-pointer disabled:opacity-55 disabled:cursor-not-allowed';
  const sizes = {
    sm: 'px-3 py-1.5 text-sm',
    md: 'px-4 py-2 text-sm',
    lg: 'px-5 py-2.5 text-base',
  }[size];

  const variants: Record<ButtonVariant, string> = {
    primary: 'bg-primary-600 hover:bg-primary-700 text-white shadow-sm',
    secondary: 'bg-white hover:bg-primary-50 text-primary-700 border border-line',
    accent: 'bg-accent-400 hover:bg-accent-500 text-primary-900 shadow-sm',
    danger: 'bg-danger hover:opacity-90 text-white shadow-sm',
    ghost: 'bg-transparent hover:bg-primary-50 text-ink-900',
  };

  return (
    <button
      disabled={disabled || loading}
      className={`${base} ${sizes} ${variants[variant]} ${className}`}
      {...rest}
    >
      {loading && (
        <span className="w-4 h-4 border-2 border-current border-t-transparent rounded-full animate-spin" />
      )}
      {children}
    </button>
  );
}

interface InputProps extends React.InputHTMLAttributes<HTMLInputElement> {
  label?: string;
  error?: string;
  hint?: string;
}

export const Input = React.forwardRef<HTMLInputElement, InputProps>(
  ({ label, error, hint, id, className = '', ...rest }, ref) => {
    const generatedId = React.useId();
    const inputId = id || rest.name || generatedId;
    return (
      <div className="w-full">
        {label && (
          <label htmlFor={inputId} className="block text-sm font-medium text-ink-900 mb-1.5">
            {label}
          </label>
        )}
        <input
          ref={ref}
          id={inputId}
          className={`w-full rounded-[8px] border bg-white px-3.5 py-2 text-sm text-ink-900 placeholder:text-ink-500 transition-colors duration-150 ${
            error ? 'border-danger' : 'border-line focus:border-primary-600'
          } ${className}`}
          {...rest}
        />
        {hint && !error && <p className="mt-1 text-xs text-ink-500">{hint}</p>}
        {error && <p className="mt-1 text-xs text-danger font-medium">{error}</p>}
      </div>
    );
  },
);
Input.displayName = 'Input';

interface SelectProps extends React.SelectHTMLAttributes<HTMLSelectElement> {
  label?: string;
  error?: string;
}

export const Select = React.forwardRef<HTMLSelectElement, SelectProps>(
  ({ label, error, id, className = '', children, ...rest }, ref) => {
    const generatedId = React.useId();
    const selectId = id || rest.name || generatedId;
    return (
      <div className="w-full">
        {label && (
          <label htmlFor={selectId} className="block text-sm font-medium text-ink-900 mb-1.5">
            {label}
          </label>
        )}
        <select
          ref={ref}
          id={selectId}
          className={`w-full rounded-[8px] border bg-white px-3.5 py-2 text-sm text-ink-900 transition-colors duration-150 ${
            error ? 'border-danger' : 'border-line focus:border-primary-600'
          } ${className}`}
          {...rest}
        >
          {children}
        </select>
        {error && <p className="mt-1 text-xs text-danger font-medium">{error}</p>}
      </div>
    );
  },
);
Select.displayName = 'Select';

export function Modal({
  open,
  onClose,
  title,
  children,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  children: React.ReactNode;
}) {
  const panelRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    panelRef.current?.focus();
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-primary-900/45 backdrop-blur-[1px] p-4"
      role="dialog"
      aria-modal="true"
      aria-label={title}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={panelRef}
        tabIndex={-1}
        className="vault-card w-full max-w-lg p-6 bg-white relative"
      >
        <div className="flex items-center justify-between mb-4">
          <h2 className="text-lg font-semibold text-ink-900">{title}</h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="p-1.5 rounded-[8px] text-ink-500 hover:bg-primary-50 hover:text-ink-900"
          >
            <X className="w-5 h-5" />
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

export function ConfirmDialog({
  open,
  onClose,
  onConfirm,
  title,
  message,
  confirmLabel = 'Confirm',
  loading = false,
}: {
  open: boolean;
  onClose: () => void;
  onConfirm: () => void;
  title: string;
  message: string;
  confirmLabel?: string;
  loading?: boolean;
}) {
  return (
    <Modal open={open} onClose={onClose} title={title}>
      <div className="flex items-start gap-3 mb-5">
        <div className="p-2 rounded-[8px] bg-red-50 text-danger shrink-0">
          <AlertTriangle className="w-5 h-5" />
        </div>
        <p className="text-sm text-ink-500 leading-relaxed">{message}</p>
      </div>
      <div className="flex items-center justify-end gap-3">
        <Button variant="secondary" onClick={onClose} disabled={loading}>
          Cancel
        </Button>
        <Button variant="danger" onClick={onConfirm} loading={loading}>
          {confirmLabel}
        </Button>
      </div>
    </Modal>
  );
}

export function PermissionChip({
  kind,
}: {
  kind: 'VIEW' | 'DOWNLOAD' | 'OWNER' | 'REVOKED' | 'ADMIN';
}) {
  if (kind === 'VIEW') {
    return (
      <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-semibold border border-primary-600 text-primary-700 bg-primary-50">
        <Eye className="w-3.5 h-3.5" />
        VIEW
      </span>
    );
  }
  if (kind === 'DOWNLOAD') {
    return (
      <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-semibold bg-primary-600 text-white">
        <Download className="w-3.5 h-3.5" />
        DOWNLOAD
      </span>
    );
  }
  if (kind === 'OWNER') {
    return (
      <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-semibold bg-accent-400 text-primary-900">
        <Crown className="w-3.5 h-3.5" />
        OWNER
      </span>
    );
  }
  if (kind === 'ADMIN') {
    return (
      <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-semibold bg-primary-900 text-white">
        <Shield className="w-3.5 h-3.5" />
        ADMIN
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-semibold bg-slate-100 text-slate-600 line-through">
      <Slash className="w-3.5 h-3.5" />
      REVOKED
    </span>
  );
}

export function PlanBadge({ code }: { code: 'FREE' | 'PRO' | 'BUSINESS' }) {
  if (code === 'PRO' || code === 'BUSINESS') {
    return (
      <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-bold bg-accent-400 text-primary-900">
        {code}
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-semibold bg-primary-100 text-primary-900">
      FREE
    </span>
  );
}

export function FileIcon({ ext, className = 'w-5 h-5' }: { ext: string; className?: string }) {
  const e = ext.toLowerCase();
  if (e === 'png' || e === 'jpg' || e === 'jpeg') {
    return <FileImage className={`${className} text-primary-600`} />;
  }
  if (e === 'xlsx') {
    return <FileSpreadsheet className={`${className} text-success`} />;
  }
  if (e === 'pdf' || e === 'docx' || e === 'txt') {
    return <FileText className={`${className} text-primary-600`} />;
  }
  return <File className={`${className} text-ink-500`} />;
}

export function ProgressBar({ percent, label }: { percent: number; label?: string }) {
  const clamped = Math.min(100, Math.max(0, percent));
  const barColor =
    clamped >= 90 ? 'bg-danger' : clamped >= 75 ? 'bg-accent-400' : 'bg-primary-600';
  return (
    <div className="w-full">
      {label && <div className="text-xs font-medium text-ink-500 mb-1.5">{label}</div>}
      <div
        className="w-full h-2.5 rounded-full bg-primary-100 overflow-hidden"
        role="progressbar"
        aria-valuenow={clamped}
        aria-valuemin={0}
        aria-valuemax={100}
      >
        <div
          className={`h-full rounded-full transition-all duration-200 ${barColor}`}
          style={{ width: `${clamped}%` }}
        />
      </div>
    </div>
  );
}

export function Skeleton({ className = 'h-6 w-full' }: { className?: string }) {
  return <div className={`animate-pulse rounded-[8px] bg-primary-100/70 ${className}`} />;
}

export function EmptyState({
  icon,
  title,
  description,
  action,
}: {
  icon: React.ReactNode;
  title: string;
  description: string;
  action?: React.ReactNode;
}) {
  return (
    <div className="vault-card p-10 text-center flex flex-col items-center justify-center">
      <div className="w-12 h-12 rounded-full bg-primary-50 text-primary-600 flex items-center justify-center mb-3">
        {icon}
      </div>
      <h3 className="text-base font-semibold text-ink-900">{title}</h3>
      <p className="text-sm text-ink-500 max-w-md mt-1 mb-4">{description}</p>
      {action}
    </div>
  );
}

export function ErrorState({
  message,
  onRetry,
}: {
  message: string;
  onRetry?: () => void;
}) {
  return (
    <div className="vault-card p-6 border-red-200 bg-red-50/40 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
      <div className="flex items-start gap-3">
        <AlertTriangle className="w-5 h-5 text-danger shrink-0 mt-0.5" />
        <div>
          <h3 className="text-sm font-semibold text-ink-900">Unable to load data</h3>
          <p className="text-sm text-ink-500 mt-0.5">{message}</p>
        </div>
      </div>
      {onRetry && (
        <Button variant="secondary" size="sm" onClick={onRetry}>
          Retry
        </Button>
      )}
    </div>
  );
}

export function Tabs<T extends string>({
  tabs,
  active,
  onChange,
}: {
  tabs: Array<{ id: T; label: string; count?: number }>;
  active: T;
  onChange: (id: T) => void;
}) {
  return (
    <div className="flex flex-wrap gap-2 border-b border-line pb-2" role="tablist">
      {tabs.map((tab) => {
        const isActive = tab.id === active;
        return (
          <button
            key={tab.id}
            role="tab"
            type="button"
            aria-selected={isActive}
            onClick={() => onChange(tab.id)}
            className={`px-3.5 py-1.5 rounded-[8px] text-sm font-medium transition-colors duration-150 cursor-pointer flex items-center gap-2 ${
              isActive
                ? 'bg-primary-600 text-white'
                : 'text-ink-500 hover:bg-primary-50 hover:text-primary-700'
            }`}
          >
            <span>{tab.label}</span>
            {tab.count !== undefined && (
              <span
                className={`px-1.5 py-0.2 rounded-full text-xs font-semibold ${
                  isActive ? 'bg-accent-400 text-primary-900' : 'bg-primary-100 text-primary-700'
                }`}
              >
                {tab.count}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}

export function Stepper({
  steps,
}: {
  steps: Array<{ label: string; completed: boolean; href?: string }>;
}) {
  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
      {steps.map((step, idx) => (
        <div
          key={step.label}
          className={`rounded-[10px] border p-3 flex items-center gap-3 ${
            step.completed ? 'bg-primary-50 border-primary-100' : 'bg-white border-line'
          }`}
        >
          <span
            className={`w-7 h-7 rounded-full flex items-center justify-center text-xs font-bold shrink-0 ${
              step.completed
                ? 'bg-primary-600 text-white'
                : 'bg-accent-400 text-primary-900'
            }`}
          >
            {step.completed ? '✓' : idx + 1}
          </span>
          <span
            className={`text-sm font-medium ${
              step.completed ? 'text-primary-900 line-through opacity-75' : 'text-ink-900'
            }`}
          >
            {step.label}
          </span>
        </div>
      ))}
    </div>
  );
}

export function DataTable<T>({
  columns,
  rows,
  keyExtractor,
}: {
  columns: Array<{ key: string; header: string; render: (row: T) => React.ReactNode; className?: string }>;
  rows: T[];
  keyExtractor: (row: T) => string;
}) {
  return (
    <div className="vault-card overflow-hidden">
      <div className="overflow-x-auto">
        <table className="w-full text-left border-collapse">
          <thead>
            <tr className="border-b border-line bg-primary-50/60">
              {columns.map((col) => (
                <th
                  key={col.key}
                  className={`px-4 py-3 text-xs font-semibold uppercase tracking-wider text-ink-500 ${col.className || ''}`}
                >
                  {col.header}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {rows.map((row) => (
              <tr key={keyExtractor(row)} className="hover:bg-primary-50/35 transition-colors">
                {columns.map((col) => (
                  <td key={col.key} className={`px-4 py-3.5 text-sm text-ink-900 ${col.className || ''}`}>
                    {col.render(row)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

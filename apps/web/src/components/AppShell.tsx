import React, { useState } from 'react';
import { Link, NavLink, useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import {
  Activity,
  Bell,
  CheckSquare,
  CreditCard,
  FileText,
  FolderLock,
  LayoutDashboard,
  Lock,
  LogOut,
  Menu,
  Receipt,
  Search,
  Share2,
  ShieldAlert,
  ShieldCheck,
  Upload,
  User,
  Users,
  X,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { api } from '../lib/api';
import { PlanBadge } from './ui';

export function AppShell({ children }: { children: React.ReactNode }) {
  const { user, entitlements, logout } = useAuth();
  const navigate = useNavigate();
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [searchTerm, setSearchTerm] = useState('');
  const [userMenuOpen, setUserMenuOpen] = useState(false);
  const [bellOpen, setBellOpen] = useState(false);

  const notifQuery = useQuery({
    queryKey: ['notifications', 'header'],
    queryFn: async () => {
      const res = await api.get('/api/notifications');
      return res.data as {
        notifications: Array<{
          id: string;
          title: string;
          message: string;
          isRead: boolean;
          link: string | null;
          createdAt: string;
        }>;
        unreadCount: number;
      };
    },
    enabled: Boolean(user),
  });

  const navItems = [
    { to: '/dashboard', label: 'Dashboard', icon: LayoutDashboard },
    { to: '/documents', label: 'My Documents', icon: FileText },
    { to: '/shared', label: 'Shared With Me', icon: Users },
    { to: '/upload', label: 'Upload Document', icon: Upload },
    { to: '/shares', label: 'Share Management', icon: Share2 },
    { to: '/audit', label: 'Audit Logs', icon: Activity },
    { to: '/tasks', label: 'Tasks & Alerts', icon: CheckSquare },
    { to: '/plans', label: 'Plans & Billing', icon: CreditCard },
    { to: '/payments/history', label: 'Payment History', icon: Receipt },
    { to: '/profile', label: 'Profile', icon: User },
    { to: '/settings/security', label: 'Security Settings', icon: Lock },
    ...(user?.role === 'ADMIN'
      ? [{ to: '/admin', label: 'Admin Console', icon: ShieldAlert }]
      : []),
  ];

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const q = searchTerm.trim();
    navigate(q ? `/documents?q=${encodeURIComponent(q)}` : '/documents');
  };

  const unreadCount = notifQuery.data?.unreadCount ?? 0;
  const recentNotifs = (notifQuery.data?.notifications ?? []).slice(0, 5);

  return (
    <div className="min-h-screen flex bg-bg text-ink-900">
      {/* Desktop fixed deep-purple sidebar */}
      <aside className="hidden lg:flex lg:flex-col lg:w-64 lg:fixed lg:inset-y-0 bg-primary-900 text-white z-30">
        <div className="h-16 px-5 flex items-center justify-between border-b border-white/10">
          <Link to="/dashboard" className="flex items-center gap-2.5 text-white font-bold text-lg">
            <span className="w-8 h-8 rounded-[8px] bg-accent-400 text-primary-900 flex items-center justify-center">
              <ShieldCheck className="w-5 h-5" />
            </span>
            <span>TrustVault</span>
          </Link>
          {entitlements && <PlanBadge code={entitlements.plan.code} />}
        </div>

        <nav className="flex-1 overflow-y-auto px-3 py-4 space-y-1" aria-label="Primary navigation">
          {navItems.map((item) => {
            const Icon = item.icon;
            return (
              <NavLink
                key={item.to}
                to={item.to}
                className={({ isActive }) =>
                  `flex items-center gap-3 px-3 py-2.5 rounded-[8px] text-sm font-medium transition-colors duration-150 ${
                    isActive
                      ? 'bg-primary-600 text-white shadow-sm'
                      : 'text-primary-100 hover:bg-white/10 hover:text-white'
                  }`
                }
              >
                <Icon className="w-4 h-4 shrink-0" />
                <span>{item.label}</span>
              </NavLink>
            );
          })}
        </nav>

        <div className="p-4 border-t border-white/10">
          <button
            type="button"
            onClick={async () => {
              await logout();
              navigate('/login');
            }}
            className="w-full flex items-center gap-2.5 px-3 py-2 rounded-[8px] text-sm font-medium text-primary-100 hover:bg-white/10 hover:text-white cursor-pointer"
          >
            <LogOut className="w-4 h-4" />
            <span>Sign out</span>
          </button>
        </div>
      </aside>

      {/* Mobile slide-over drawer */}
      {mobileNavOpen && (
        <div
          className="fixed inset-0 z-50 lg:hidden bg-primary-900/60"
          onClick={(e) => {
            if (e.target === e.currentTarget) setMobileNavOpen(false);
          }}
        >
          <aside className="w-72 h-full bg-primary-900 text-white flex flex-col">
            <div className="h-16 px-4 flex items-center justify-between border-b border-white/10">
              <span className="flex items-center gap-2 font-bold text-lg">
                <FolderLock className="w-5 h-5 text-accent-400" />
                TrustVault
              </span>
              <button
                type="button"
                aria-label="Close navigation menu"
                onClick={() => setMobileNavOpen(false)}
                className="p-1.5 rounded hover:bg-white/10"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <nav className="flex-1 overflow-y-auto p-3 space-y-1">
              {navItems.map((item) => {
                const Icon = item.icon;
                return (
                  <NavLink
                    key={item.to}
                    to={item.to}
                    onClick={() => setMobileNavOpen(false)}
                    className={({ isActive }) =>
                      `flex items-center gap-3 px-3 py-2.5 rounded-[8px] text-sm font-medium ${
                        isActive ? 'bg-primary-600 text-white' : 'text-primary-100 hover:bg-white/10'
                      }`
                    }
                  >
                    <Icon className="w-4 h-4" />
                    <span>{item.label}</span>
                  </NavLink>
                );
              })}
            </nav>
          </aside>
        </div>
      )}

      {/* Main area */}
      <div className="flex-1 lg:pl-64 flex flex-col min-w-0">
        {/* White top bar */}
        <header className="sticky top-0 z-20 h-16 bg-white border-b border-line px-4 sm:px-6 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 flex-1 min-w-0">
            <button
              type="button"
              onClick={() => setMobileNavOpen(true)}
              aria-label="Open navigation menu"
              className="lg:hidden p-2 rounded-[8px] text-ink-900 hover:bg-primary-50"
            >
              <Menu className="w-5 h-5" />
            </button>

            <form onSubmit={handleSearchSubmit} className="relative flex-1 max-w-md">
              <Search className="w-4 h-4 text-ink-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="search"
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                placeholder="Search your vault documents..."
                aria-label="Search your vault documents"
                className="w-full pl-9 pr-3 py-1.5 rounded-[8px] border border-line bg-bg text-sm text-ink-900 placeholder:text-ink-500 focus:bg-white focus:border-primary-600"
              />
            </form>
          </div>

          <div className="flex items-center gap-2 sm:gap-3 relative">
            {/* Notification bell */}
            <div className="relative">
              <button
                type="button"
                onClick={() => {
                  setBellOpen((o) => !o);
                  setUserMenuOpen(false);
                }}
                aria-label="Notifications"
                className="relative p-2 rounded-[8px] text-ink-900 hover:bg-primary-50 cursor-pointer"
              >
                <Bell className="w-5 h-5" />
                {unreadCount > 0 && (
                  <span
                    aria-label={`${unreadCount} unread notifications`}
                    className="absolute top-1.5 right-1.5 w-2.5 h-2.5 rounded-full bg-accent-400 ring-2 ring-white"
                  />
                )}
              </button>

              {bellOpen && (
                <div className="absolute right-0 mt-2 w-80 vault-card p-3 bg-white z-40">
                  <div className="flex items-center justify-between pb-2 border-b border-line">
                    <span className="text-sm font-semibold text-ink-900">
                      Notifications ({unreadCount} unread)
                    </span>
                    <Link
                      to="/tasks"
                      onClick={() => setBellOpen(false)}
                      className="text-xs font-semibold text-primary-600 hover:text-primary-700"
                    >
                      View all
                    </Link>
                  </div>
                  <div className="divide-y divide-line max-h-72 overflow-y-auto">
                    {recentNotifs.length === 0 ? (
                      <p className="py-6 text-center text-xs text-ink-500">No notifications yet</p>
                    ) : (
                      recentNotifs.map((n) => (
                        <Link
                          key={n.id}
                          to={n.link || '/tasks'}
                          onClick={() => setBellOpen(false)}
                          className={`block py-2.5 px-2 rounded hover:bg-primary-50/50 ${
                            !n.isRead ? 'bg-accent-50/60' : ''
                          }`}
                        >
                          <p className="text-xs font-semibold text-ink-900">{n.title}</p>
                          <p className="text-xs text-ink-500 line-clamp-2 mt-0.5">{n.message}</p>
                        </Link>
                      ))
                    )}
                  </div>
                </div>
              )}
            </div>

            {/* User menu */}
            <div className="relative">
              <button
                type="button"
                onClick={() => {
                  setUserMenuOpen((o) => !o);
                  setBellOpen(false);
                }}
                aria-label="User menu"
                className="flex items-center gap-2 p-1.5 rounded-[8px] hover:bg-primary-50 cursor-pointer"
              >
                <span
                  className="w-8 h-8 rounded-full text-white text-xs font-bold flex items-center justify-center shrink-0"
                  style={{ backgroundColor: user?.avatarColor || '#6D28D9' }}
                >
                  {(user?.name || 'U')
                    .split(' ')
                    .map((p) => p[0])
                    .join('')
                    .slice(0, 2)
                    .toUpperCase()}
                </span>
                <span className="hidden sm:block text-left">
                  <span className="block text-xs font-semibold text-ink-900 leading-tight">
                    {user?.name}
                  </span>
                  <span className="block text-[11px] text-ink-500 leading-tight">{user?.email}</span>
                </span>
              </button>

              {userMenuOpen && (
                <div className="absolute right-0 mt-2 w-52 vault-card p-2 bg-white z-40 space-y-1">
                  <Link
                    to="/profile"
                    onClick={() => setUserMenuOpen(false)}
                    className="block px-3 py-2 rounded-[6px] text-sm text-ink-900 hover:bg-primary-50"
                  >
                    User Profile
                  </Link>
                  <Link
                    to="/settings/security"
                    onClick={() => setUserMenuOpen(false)}
                    className="block px-3 py-2 rounded-[6px] text-sm text-ink-900 hover:bg-primary-50"
                  >
                    Security Settings
                  </Link>
                  <Link
                    to="/plans"
                    onClick={() => setUserMenuOpen(false)}
                    className="block px-3 py-2 rounded-[6px] text-sm text-ink-900 hover:bg-primary-50"
                  >
                    Subscription Plans
                  </Link>
                  <button
                    type="button"
                    onClick={async () => {
                      setUserMenuOpen(false);
                      await logout();
                      navigate('/login');
                    }}
                    className="w-full text-left px-3 py-2 rounded-[6px] text-sm text-danger hover:bg-red-50 cursor-pointer"
                  >
                    Sign out
                  </button>
                </div>
              )}
            </div>
          </div>
        </header>

        <main className="flex-1 p-4 sm:p-6 pb-20 lg:pb-8">
          <div className="max-w-[1200px] mx-auto">{children}</div>
        </main>

        {/* Mobile bottom quick navigation */}
        <nav
          aria-label="Mobile quick navigation"
          className="lg:hidden fixed bottom-0 inset-x-0 bg-primary-900 text-white border-t border-white/10 flex justify-around py-2 z-20"
        >
          {[
            { to: '/dashboard', label: 'Home', icon: LayoutDashboard },
            { to: '/documents', label: 'Docs', icon: FileText },
            { to: '/upload', label: 'Upload', icon: Upload },
            { to: '/shared', label: 'Shared', icon: Users },
            { to: '/audit', label: 'Audit', icon: Activity },
          ].map((item) => {
            const Icon = item.icon;
            return (
              <NavLink
                key={item.to}
                to={item.to}
                className={({ isActive }) =>
                  `flex flex-col items-center gap-0.5 px-2 py-1 text-[11px] font-medium ${
                    isActive ? 'text-accent-400' : 'text-primary-100'
                  }`
                }
              >
                <Icon className="w-4 h-4" />
                <span>{item.label}</span>
              </NavLink>
            );
          })}
        </nav>
      </div>
    </div>
  );
}

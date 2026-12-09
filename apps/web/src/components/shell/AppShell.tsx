/**
 * Layout patterns adapted from Kiranism/next-shadcn-dashboard-starter.
 * MIT License, Copyright (c) 2023 Kiranism. Reference only; existing auth/spec wins.
 * https://github.com/Kiranism/next-shadcn-dashboard-starter/blob/main/src/components/layout/app-sidebar.tsx
 * MIT permission notice: ./REFERENCE-LICENSE.md.
 */
'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import {
  Search,
  LogOut,
  ChevronRight,
  LayoutDashboard,
  Package,
  Truck,
  DollarSign,
  FileText,
  Users,
  Settings,
} from 'lucide-react';
import { useAuth } from '@/context/AuthContext';
import { revokeCurrentSession } from '../sessions/session-api';
import {
  Sidebar,
  SidebarContent,
  SidebarGroup,
  SidebarMenu,
  SidebarProvider,
  SidebarTrigger,
  useSidebar,
} from '../ui/sidebar';
import { CommandPalette } from './CommandPalette';
import {
  currentHref,
  deriveBreadcrumbs,
  getNavigation,
  personalTargets,
  resolveRolePermissions,
  type Crumb,
  type NavTarget,
  type RoleConfiguration,
  type ShellProfile,
} from './navigation';
import {
  entitlementsOf,
  ShopEntitlementsContext,
  UNKNOWN_ENTITLEMENTS,
  type ShopEntitlements,
} from '@/features/shop-entitlements/shop-entitlements';
import type { ShopLifecycleState } from '@shipde/contracts';
import { ShopLifecycleBanner, stateOf } from '@/features/shop-lifecycle/lifecycle';
import { userRoleLabel } from '@/features/user-list/user-list-query';

export const ShellTargets = React.createContext<readonly NavTarget[]>([]);
export const ShellPermissions = React.createContext<readonly string[] | null>(null);
/**
 * False while /me or /roles failed or belongs to an older session. `ShellPermissions` is then
 * `[]` as a placeholder, which is not proof of denial: gates and redirects must wait.
 */
export const ShellGrantsKnown = React.createContext<boolean>(true);

/**
 * Reloads /me and /roles like the navigation retry, keeping the current page mounted. Gates use
 * it so a role granted mid-session can be re-checked without a full page reload.
 */
export const ShellRefreshGrants = React.createContext<() => void>(() => {});
/**
 * The role confirmed by this session's fresh /me, or null while unknown or failed. Unlike the
 * cached user role it never survives a 503, so platform-only redirects can rely on it.
 */
export const ShellConfirmedRole = React.createContext<string | null>(null);

export function ShellSkeleton() {
  return (
    <div role="status" aria-label="Đang tải ứng dụng" aria-busy="true" className="shell-skeleton">
      <div className="hidden md:block space-y-4 p-4">
        <div className="h-10 rounded bg-(--bg-subtle)" />
        {Array.from({ length: 6 }, (_, i) => (
          <div key={i} className="h-8 rounded bg-(--bg-subtle)" />
        ))}
      </div>
      <div className="p-4 space-y-6">
        <div className="h-12 rounded bg-(--bg-subtle)" />
        <div className="h-64 rounded bg-(--bg-subtle)" />
        <span className="sr-only">Đang tải ứng dụng</span>
      </div>
    </div>
  );
}
interface SidebarSectionDef {
  id: string;
  label: string;
  icon: typeof Package;
  groups: readonly string[];
  preferred: readonly string[];
}

const SIDEBAR_SECTIONS: readonly SidebarSectionDef[] = [
  {
    id: 'overview',
    label: 'Tổng quan',
    icon: LayoutDashboard,
    groups: ['Tổng quan'],
    preferred: ['/dashboard', '/?view=dashboard'],
  },
  {
    id: 'orders',
    label: 'Đơn hàng',
    icon: Package,
    groups: ['Đơn hàng'],
    preferred: ['/?view=shipments', '/orders/new'],
  },
  {
    id: 'delivery',
    label: 'Giao hàng & Hoàn',
    icon: Truck,
    groups: ['Vận hành giao hàng'],
    preferred: ['/exceptions', '/?view=exceptions', '/returns/expected'],
  },
  {
    id: 'finance',
    label: 'Đối soát & COD',
    icon: DollarSign,
    groups: ['Đối soát', 'Báo cáo'],
    preferred: ['/reconciliation/cod-dashboard', '/?view=reconciliation'],
  },
  {
    id: 'claims',
    label: 'Khiếu nại',
    icon: FileText,
    groups: ['Khiếu nại'],
    preferred: ['/?view=claims'],
  },
  {
    id: 'team',
    label: 'Nhân sự & Phân quyền',
    icon: Users,
    groups: ['Nhân sự & Phân quyền'],
    preferred: ['/settings/users', '/settings/roles'],
  },
  {
    id: 'settings',
    label: 'Cài đặt & Hỗ trợ',
    icon: Settings,
    groups: ['Cấu hình', 'Hỗ trợ', 'Quản trị', 'Quản trị Ship Dễ'],
    preferred: ['/settings/shop', '/?view=settings', '/support'],
  },
];

function sectionTargetsOf(section: SidebarSectionDef, targets: NavTarget[]): NavTarget[] {
  return targets.filter((t) => section.groups.includes(t.group));
}

function activeSectionOf(targets: NavTarget[], activeHref: string): SidebarSectionDef | null {
  const matched =
    targets.find((t) => t.href === activeHref) ??
    targets
      .filter((t) => !t.href.includes('?') && activeHref.startsWith(t.href + '/'))
      .sort((a, b) => b.href.length - a.href.length)[0];
  if (!matched) return null;
  return SIDEBAR_SECTIONS.find((s) => s.groups.includes(matched.group)) ?? null;
}

export function ShellNavigation({
  targets,
  activeHref,
  onNavigate,
}: {
  targets: NavTarget[];
  activeHref: string;
  onNavigate?: () => void;
}) {
  const activeSection = activeSectionOf(targets, activeHref);
  const visibleSections = SIDEBAR_SECTIONS.map((section) => ({
    section,
    items: sectionTargetsOf(section, targets),
  })).filter(({ items }) => items.length > 0);
  // Full multi-domain owners (6-7 sections) get the compact 7-section sidebar paired with
  // horizontal sub-nav tabs; narrower scoped roles keep direct 1-click links in the sidebar.
  const useCompactSections = visibleSections.length >= 6;

  if (!useCompactSections) {
    const groups = Array.from(new Set(targets.map((t) => t.group)));
    return (
      <nav aria-label="Điều hướng chính">
        <SidebarContent>
          {groups.map((group) => (
            <SidebarGroup key={group} label={group}>
              <SidebarMenu>
                {targets
                  .filter((t) => t.group === group)
                  .map((target) => (
                    <li key={target.id}>
                      <Link
                        href={target.href}
                        onClick={onNavigate}
                        className="shell-nav-link"
                        aria-label={target.label}
                        title={target.label}
                        aria-current={activeHref === target.href ? 'page' : undefined}
                      >
                        <target.icon size={18} aria-hidden="true" />
                        <span className="shell-nav-label">{target.label}</span>
                      </Link>
                    </li>
                  ))}
              </SidebarMenu>
            </SidebarGroup>
          ))}
          {!targets.length && (
            <p role="status" className="shell-empty-nav">
              Chưa có mục điều hướng. Liên hệ quản trị viên để được cấp quyền.
            </p>
          )}
        </SidebarContent>
      </nav>
    );
  }

  return (
    <nav aria-label="Điều hướng chính">
      <SidebarContent>
        {visibleSections.length > 0 ? (
          <SidebarGroup label="Menu chính">
            <SidebarMenu>
              {visibleSections.map(({ section, items }) => {
                const isActive = activeSection?.id === section.id;
                const activeMatch = items.find((t) => t.href === activeHref);
                const primary =
                  activeMatch ??
                  section.preferred
                    .map((href) => items.find((t) => t.href === href))
                    .find((t): t is NavTarget => Boolean(t)) ??
                  items[0];
                return (
                  <li key={section.id}>
                    <Link
                      href={primary.href}
                      onClick={onNavigate}
                      className="shell-nav-link"
                      aria-label={section.label}
                      title={section.label}
                      aria-current={isActive ? 'page' : undefined}
                    >
                      <section.icon size={18} aria-hidden="true" />
                      <span className="shell-nav-label">{section.label}</span>
                    </Link>
                  </li>
                );
              })}
            </SidebarMenu>
          </SidebarGroup>
        ) : (
          <p role="status" className="shell-empty-nav">
            Chưa có mục điều hướng. Liên hệ quản trị viên để được cấp quyền.
          </p>
        )}
      </SidebarContent>
    </nav>
  );
}

const MAX_VISIBLE_SUBTABS = 6;

export function ShellSectionTabs({
  targets,
  activeHref,
}: {
  targets: NavTarget[];
  activeHref: string;
}) {
  const listRef = useRef<HTMLUListElement>(null);
  useEffect(() => {
    const list = listRef.current;
    const current = list?.querySelector('[aria-current="page"]');
    if (!list || !current) return;
    const tab = current.getBoundingClientRect();
    const row = list.getBoundingClientRect();
    if (tab.right > row.right) list.scrollLeft += tab.right - row.right;
    else if (tab.left < row.left) list.scrollLeft += tab.left - row.left;
  }, [activeHref, targets]);

  const visibleSectionCount = SIDEBAR_SECTIONS.filter(
    (s) => sectionTargetsOf(s, targets).length > 0
  ).length;
  if (visibleSectionCount < 6) return null;
  const activeSection = activeSectionOf(targets, activeHref);
  if (!activeSection) return null;
  const items = sectionTargetsOf(activeSection, targets);
  if (items.length <= 1) return null;

  const isTargetCurrent = (target: NavTarget) =>
    activeHref === target.href ||
    (!target.href.includes('?') && activeHref.startsWith(target.href + '/'));

  let primaryTabs = items.slice(0, MAX_VISIBLE_SUBTABS);
  let overflowTabs = items.slice(MAX_VISIBLE_SUBTABS);

  const activeOverflowIdx = overflowTabs.findIndex(isTargetCurrent);
  if (activeOverflowIdx >= 0 && primaryTabs.length > 0) {
    const promoted = overflowTabs[activeOverflowIdx];
    const demoted = primaryTabs[primaryTabs.length - 1];
    primaryTabs = [...primaryTabs.slice(0, -1), promoted];
    overflowTabs = [
      demoted,
      ...overflowTabs.slice(0, activeOverflowIdx),
      ...overflowTabs.slice(activeOverflowIdx + 1),
    ];
  }

  return (
    <nav aria-label={`Danh mục con ${activeSection.label}`} className="shell-subnav">
      <ul ref={listRef} className="shell-subnav-list">
        {primaryTabs.map((target) => (
          <li key={target.id}>
            <Link
              href={target.href}
              className="shell-subnav-tab"
              aria-current={isTargetCurrent(target) ? 'page' : undefined}
            >
              <target.icon size={15} aria-hidden="true" />
              <span>{target.label}</span>
            </Link>
          </li>
        ))}
      </ul>
      {overflowTabs.length > 0 && (
        <details
          className="shell-subnav-more"
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              event.currentTarget.open = false;
              event.currentTarget.querySelector('summary')?.focus();
            }
          }}
        >
          <summary className="shell-subnav-tab">
            <span>Thêm ({overflowTabs.length})</span>
            <ChevronRight size={14} aria-hidden="true" className="rotate-90" />
          </summary>
          <div className="shell-subnav-popover">
            {overflowTabs.map((target) => (
              <Link
                key={target.id}
                href={target.href}
                className="shell-nav-link"
                aria-current={isTargetCurrent(target) ? 'page' : undefined}
                onClick={(event) => {
                  event.currentTarget.closest('details')?.removeAttribute('open');
                }}
              >
                <target.icon size={15} aria-hidden="true" />
                <span>{target.label}</span>
              </Link>
            ))}
          </div>
        </details>
      )}
    </nav>
  );
}
export function ShellBreadcrumbs({ crumbs }: { crumbs: Crumb[] }) {
  return (
    <nav aria-label="Đường dẫn trang" className="min-w-0">
      <ol className="flex min-w-0 items-center gap-2 text-sm">
        {crumbs.map((crumb, index) => (
          <li
            key={index}
            className={
              'flex min-w-0 items-center gap-2 ' +
              (index < crumbs.length - 1 ? 'hidden sm:flex' : '')
            }
          >
            {index > 0 && (
              <ChevronRight size={14} aria-hidden="true" className="hidden shrink-0 sm:block" />
            )}
            {index === crumbs.length - 1 ? (
              <span className="truncate" aria-current="page">
                {crumb.label}
              </span>
            ) : crumb.href ? (
              <Link className="truncate" href={crumb.href}>
                {crumb.label}
              </Link>
            ) : (
              <span className="truncate text-(--text-secondary)">{crumb.label}</span>
            )}
          </li>
        ))}
      </ol>
    </nav>
  );
}
function ShellChrome({
  targets,
  children,
  onLogout,
  logoutPending,
  onRefreshGrants,
}: {
  targets: NavTarget[];
  children: React.ReactNode;
  onLogout: () => void;
  logoutPending: boolean;
  onRefreshGrants: () => void;
}) {
  const { user } = useAuth();
  const pathname = usePathname();
  const query = useSearchParams().toString();
  const overviewSibling =
    pathname === '/dashboard' ? targets.find((target) => target.id === 'dashboard') : undefined;
  const [paletteOpen, setPaletteOpen] = useState(false);
  const { setOpenMobile } = useSidebar();
  useEffect(() => {
    const handleKey = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        // Do not stack a new modal over an existing business form.
        if (event.shiftKey || document.querySelector('dialog[open], [role="dialog"]')) return;
        event.preventDefault();
        setPaletteOpen(true);
      }
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, []);
  return (
    <>
      <a href="#shell-content" className="shell-skip-link">
        Đến nội dung chính
      </a>
      <Sidebar>
        <Link href="/" className="shell-brand" onClick={() => setOpenMobile(false)}>
          <span className="shell-brand-icon" aria-hidden="true">
            S
          </span>
          <span className="shell-nav-label">Ship Dễ</span>
        </Link>
        <ShellNavigation
          targets={targets}
          activeHref={currentHref(pathname, query)}
          onNavigate={() => setOpenMobile(false)}
        />
      </Sidebar>
      <div className="shell-inset">
        <header className="shell-header">
          <SidebarTrigger />
          <ShellBreadcrumbs crumbs={deriveBreadcrumbs(pathname, query, targets)} />
          <div className="ml-auto flex shrink-0 items-center gap-1">
            {overviewSibling && (
              <Link href={overviewSibling.href} className="shell-nav-link">
                {overviewSibling.label}
              </Link>
            )}
            <button
              type="button"
              className="shell-icon-button"
              aria-label="Chuyển đến trang (Ctrl hoặc Command K) ⌘K"
              aria-keyshortcuts="Control+K Meta+K"
              onClick={() => setPaletteOpen(true)}
            >
              <Search size={18} aria-hidden="true" />
              <kbd aria-hidden="true" className="hidden lg:inline text-xs">
                ⌘K
              </kbd>
            </button>
            <details
              className="shell-user-menu"
              onKeyDown={(event) => {
                if (event.key === 'Escape') {
                  event.currentTarget.open = false;
                  event.currentTarget.querySelector('summary')?.focus();
                }
              }}
            >
              <summary className="shell-icon-button">
                <span className="sr-only">Menu tài khoản</span>
                <span className="shell-avatar">{user?.full_name?.charAt(0) || 'U'}</span>
                <span className="hidden lg:inline max-w-32 truncate">{user?.full_name}</span>
              </summary>
              <div className="shell-user-content">
                <p className="px-3 py-2 font-semibold">{user?.full_name}</p>
                <p className="px-3 pb-2 text-xs text-(--text-secondary)">
                  {String(user?.role) === 'PLATFORM_ADMIN'
                    ? 'Quản trị nền tảng'
                    : user?.role && userRoleLabel(String(user.role))}
                </p>
                {personalTargets.map((target) => (
                  <Link
                    key={target.href}
                    href={target.href}
                    className="shell-nav-link"
                    onClick={(event) => {
                      event.currentTarget.closest('details')?.removeAttribute('open');
                    }}
                  >
                    <target.icon size={16} aria-hidden="true" />
                    {target.label}
                  </Link>
                ))}
                <Link
                  href="/onboarding"
                  className="shell-nav-link"
                  onClick={(event) =>
                    event.currentTarget.closest('details')?.removeAttribute('open')
                  }
                >
                  Thiết lập ban đầu
                </Link>
                <button
                  type="button"
                  className="shell-nav-link w-full text-(--status-risk-text)"
                  onClick={onLogout}
                  disabled={logoutPending}
                >
                  <LogOut size={16} aria-hidden="true" />
                  {logoutPending ? 'Đang đăng xuất' : 'Đăng xuất'}
                </button>
              </div>
            </details>
          </div>
        </header>
        {!overviewSibling && (
          <ShellSectionTabs targets={targets} activeHref={currentHref(pathname, query)} />
        )}
        <div id="shell-content" tabIndex={-1} className="min-w-0">
          <ShellRefreshGrants.Provider value={onRefreshGrants}>
            {children}
          </ShellRefreshGrants.Provider>
        </div>
      </div>
      {paletteOpen && <CommandPalette targets={targets} onClose={() => setPaletteOpen(false)} />}
    </>
  );
}

export function AppShell({
  defaultOpen,
  children,
}: {
  defaultOpen: boolean;
  children: React.ReactNode;
}) {
  const { isAuthenticated, isHydrating, token, logout } = useAuth();
  const logoutInFlight = useRef(false);
  const [logoutPending, setLogoutPending] = useState(false);
  const [logoutUnconfirmed, setLogoutUnconfirmed] = useState(false);
  const router = useRouter();
  // The result belongs to the previous sign-out. Clear it when a new session starts.
  if (token && logoutUnconfirmed) setLogoutUnconfirmed(false);

  const handleLogout = async () => {
    const isSameSession = () => localStorage.getItem('shipde_token') === token;
    if (!token || logoutInFlight.current || !isSameSession()) return;
    logoutInFlight.current = true;
    setLogoutPending(true);

    try {
      const revoked = await revokeCurrentSession(
        token,
        isSameSession,
        AbortSignal.timeout(4_000)
      ).catch(() => false);
      if (isSameSession()) {
        setLogoutUnconfirmed(!revoked);
        logout();
        // An explicit sign-out lands on the login screen, not on the page's expired-session panel.
        router.replace('/');
      }
    } finally {
      logoutInFlight.current = false;
      setLogoutPending(false);
    }
  };
  const pathname = usePathname();
  const [navigation, setNavigation] = useState<{
    token: string;
    permissions: string[];
    targets: NavTarget[];
    role?: string;
    /** FEAT-ADM-06: the shop's capabilities and reached limits from the same `/me` answer. */
    entitlements?: ShopEntitlements;
    error?: 'forbidden' | 'error';
    setupOnly?: boolean;
    retrying?: boolean;
    /** FEAT-ADM-05: the shop's lifecycle state from /me, for the console banner. */
    shopState?: ShopLifecycleState | null;
  } | null>(null);
  const [retry, setRetry] = useState(0);
  const refreshGrants = useCallback(() => setRetry((value) => value + 1), []);
  const publicRoute = [
    '/register',
    '/forgot-password',
    '/reset-password',
    '/invite/accept',
    '/recipient-tracking',
    '/paseo',
  ].some((p) => pathname === p || pathname.startsWith(p + '/'));
  useEffect(() => {
    if (!token || publicRoute) {
      // A sign-out must not leave the previous account's navigation behind.
      // eslint-disable-next-line react-hooks/set-state-in-effect -- session transition cleanup
      setNavigation(null);
      return;
    }
    if (!isAuthenticated) {
      // Setup-scoped session (MFA enrollment): live APIs answer 403 until setup completes.
      setNavigation({ token, permissions: [], targets: [], setupOnly: true });
      return;
    }
    const abort = new AbortController();
    const api = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';
    const load = async () => {
      try {
        const options = { headers: { Authorization: 'Bearer ' + token }, signal: abort.signal };
        const profileResponse = await fetch(api + '/api/v1/me', options);
        const profileBody = await profileResponse.json().catch(() => undefined);
        const profile: ShellProfile | undefined = profileResponse.ok
          ? profileBody?.data
          : undefined;
        // A CLOSED shop refuses its non-owners with SHOP_CLOSED; the banner still says why.
        const shopState =
          profileBody?.error?.code === 'SHOP_CLOSED'
            ? 'CLOSED'
            : stateOf(profileBody?.data?.merchant?.lifecycle_state);
        if (profile?.role === 'PLATFORM_ADMIN') {
          // Only an active, shopless platform session gets the platform menu; the API still decides.
          const platformSession =
            profile.merchant_id === null && profile.status?.trim().toLowerCase() === 'active';
          if (!abort.signal.aborted)
            setNavigation({
              token,
              permissions: [],
              targets: platformSession ? getNavigation([], profile.role) : [],
              // Confirm the platform audience only for the same active, shopless session.
              role: platformSession ? profile.role : undefined,
            });
          return;
        }
        const rolesResponse = await fetch(api + '/api/v1/roles', options);
        if (!profileResponse.ok || !rolesResponse.ok) {
          if (!abort.signal.aborted)
            setNavigation({
              token,
              permissions: [],
              targets: [],
              shopState,
              error: [profileResponse.status, rolesResponse.status].some(
                (status) => status === 401 || status === 403
              )
                ? 'forbidden'
                : 'error',
            });
          return;
        }
        const roles = (await rolesResponse.json()).data.roles as RoleConfiguration[];
        if (!Array.isArray(roles) || !profile?.role) throw new Error('Invalid navigation response');
        const permissions = resolveRolePermissions(profile, roles);
        const entitlements = entitlementsOf(profile);
        if (!abort.signal.aborted)
          setNavigation({
            token,
            permissions,
            targets: getNavigation(permissions, profile.role, entitlements.capabilities),
            role: profile.role,
            entitlements,
            shopState,
          });
      } catch {
        if (!abort.signal.aborted)
          setNavigation({ token, permissions: [], targets: [], error: 'error' });
      }
    };
    void load();
    return () => abort.abort();
  }, [isAuthenticated, token, retry, publicRoute]);
  // Wrapping follows the session token, not the user object: the MFA setup-to-full
  // upgrade flips the user mid-flow and must never remount the active page.
  // The console route itself stays unframed until a full session exists so the
  // login/enrollment views keep their chromeless presentation and local state.
  const sessionScoped = pathname === '/' ? isAuthenticated : !!token;
  if (publicRoute || (!isHydrating && !sessionScoped)) {
    return (
      <>
        {logoutUnconfirmed && !token && (
          <section className="modern-card m-4 flex flex-wrap items-center justify-between gap-2 p-4">
            <p role="alert" className="text-sm text-(--status-risk-text)">
              Bạn đã đăng xuất trên trình duyệt này. Chưa xác nhận máy chủ đã thu hồi phiên này.
              Đăng nhập lại và kiểm tra Phiên đăng nhập để thu hồi nếu phiên vẫn còn hoạt động.
            </p>
            <button
              type="button"
              className="btn-secondary"
              onClick={() => setLogoutUnconfirmed(false)}
            >
              Đóng thông báo
            </button>
          </section>
        )}
        {children}
      </>
    );
  }
  // While navigation (re)loads the last known navigation stays rendered so the
  // current page and its unsaved state remain mounted.
  if (isHydrating || !navigation) return <ShellSkeleton />;
  const confirmedRole =
    navigation.token === token && !navigation.error ? (navigation.role ?? null) : null;
  return (
    <SidebarProvider defaultOpen={defaultOpen}>
      <ShellChrome
        targets={navigation.targets}
        onLogout={() => void handleLogout()}
        logoutPending={logoutPending}
        onRefreshGrants={refreshGrants}
      >
        <ShopLifecycleBanner
          state={navigation.token === token ? navigation.shopState : undefined}
        />
        {navigation.error && (
          <section role="alert" className="m-4 modern-card p-4">
            <h1 className="font-semibold">
              {navigation.error === 'forbidden'
                ? 'Bạn không có quyền tải điều hướng (403)'
                : 'Không thể tải điều hướng'}
            </h1>
            <p className="my-2">
              {navigation.error === 'forbidden'
                ? 'Đăng nhập lại hoặc liên hệ quản trị viên. Dữ liệu chưa được thay đổi.'
                : 'Kiểm tra kết nối và thử lại. Dữ liệu chưa được thay đổi.'}
            </p>
            <button
              className="btn-secondary"
              type="button"
              disabled={navigation.retrying}
              onClick={() => {
                // Retain the current page and unsaved form state during a navigation retry.
                setNavigation({ ...navigation, retrying: true });
                setRetry((value) => value + 1);
              }}
            >
              {navigation.retrying ? 'Đang tải…' : 'Thử lại'}
            </button>
          </section>
        )}
        {navigation.setupOnly && (
          <section role="status" className="m-4 modern-card p-4">
            <p className="font-semibold">
              Tài khoản cần hoàn tất thiết lập xác thực hai yếu tố trước khi truy cập ứng dụng.
            </p>
            <Link href="/settings/security" className="btn-secondary mt-2 inline-flex">
              Thiết lập ngay
            </Link>
          </section>
        )}
        <ShellGrantsKnown.Provider value={navigation.token === token && !navigation.error}>
          <ShellPermissions.Provider
            value={navigation.token === token ? navigation.permissions : []}
          >
            <ShellTargets.Provider value={navigation.token === token ? navigation.targets : []}>
              <ShellConfirmedRole.Provider value={confirmedRole}>
                <ShopEntitlementsContext.Provider
                  value={
                    (navigation.token === token && navigation.entitlements) || UNKNOWN_ENTITLEMENTS
                  }
                >
                  {children}
                </ShopEntitlementsContext.Provider>
              </ShellConfirmedRole.Provider>
            </ShellTargets.Provider>
          </ShellPermissions.Provider>
        </ShellGrantsKnown.Provider>
      </ShellChrome>
    </SidebarProvider>
  );
}

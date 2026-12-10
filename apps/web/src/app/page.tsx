'use client';

import React, { useState, useEffect } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useAuth } from '@/context/AuthContext';
import {
  ShellConfirmedRole,
  ShellGrantsKnown,
  ShellPermissions,
  ShellTargets,
} from '@/components/shell/AppShell';
import { overviewEntryRedirect } from '@/components/overview-entry';
import { consoleResultDestination, legacyDestination } from '@/components/shell/legacy-destination';
import { sectionDestination } from '@/components/shell/navigation';
import { LoginView } from '@/components/auth/LoginView';
import { RegisterView } from '@/components/auth/RegisterView';
import { landingPathForRole, takeSignIn } from '@/components/auth/landing';
import Link from 'next/link';

import { ReturnScanTab } from '@/components/ReturnScanTab';
import { GlobalSearchModal } from '@/components/GlobalSearchModal';
import { OrderIngestionHandoffLink } from '@/features/order-ingestion/OrderIngestionHandoffLink';

import {
  AlertTriangle,
  Database,
  DollarSign,
  FileText,
  Key,
  LayoutDashboard,
  Package,
  RotateCcw,
  Search,
  Settings,
  ShieldCheck,
  TrendingUp,
} from 'lucide-react';

export default function ShipDeConsoleApp() {
  const { user, isAuthenticated, isHydrating } = useAuth();
  const [authMode, setAuthMode] = useState<'LOGIN' | 'REGISTER'>('LOGIN');

  const searchParams = useSearchParams();
  const pathname = usePathname();
  const router = useRouter();
  const currentRole = user?.role || 'OWNER';
  const platformAdmin = isAuthenticated && String(user?.role) === 'PLATFORM_ADMIN';

  const targets = React.useContext(ShellTargets);
  const overviewTarget =
    pathname === '/' ? overviewEntryRedirect(searchParams.get('view'), targets) : null;
  // FEAT-COM-01 legacy views: bookmarks with a live screen open it instead of sample rows.
  const legacyTarget =
    pathname === '/' ? legacyDestination(searchParams.get('view') ?? '', searchParams) : null;

  const grantsKnown = React.useContext(ShellGrantsKnown);
  const confirmedRole = React.useContext(ShellConfirmedRole);
  // Explicit platform bookmarks (admin_matrix, admin_unmapped) follow the audience the shell
  // confirmed through this session's /me, never the cached role: a stale cache plus a failed
  // /me must not open (and read) a platform screen.
  const platformConfirmed = grantsKnown && confirmedRole === 'PLATFORM_ADMIN';
  const platformLegacyTarget = legacyTarget?.startsWith('/admin/') ? legacyTarget : null;

  useEffect(() => {
    if (isHydrating || !isAuthenticated) return;
    if (platformLegacyTarget && (platformAdmin || platformConfirmed)) {
      if (platformConfirmed) router.replace(platformLegacyTarget);
      return;
    }
    if (takeSignIn() || platformAdmin) {
      router.replace(landingPathForRole(user?.role));
    } else if (overviewTarget) {
      router.replace(overviewTarget);
    }
  }, [
    isHydrating,
    isAuthenticated,
    platformAdmin,
    platformConfirmed,
    user?.role,
    overviewTarget,
    platformLegacyTarget,
    router,
  ]);
  // Role-based console views. Only `returns` renders here; every other view opens its live
  // screen through legacyDestination (the sample Control Tower, shipment list and three-ledger
  // report were removed because they showed made-up figures as the shop's own).
  const getTabsForRole = (role: string) => {
    switch (role) {
      case 'OPS_CSKH':
        return [
          { id: 'dashboard', label: 'Tổng Quan CSKH', icon: LayoutDashboard },
          { id: 'exceptions', label: 'Hộp Việc Cứu Đơn', icon: AlertTriangle },
          { id: 'shipments', label: 'Tra Cứu Vận Đơn', icon: Package },
          { id: 'claims', label: 'Khiếu Nại Giao Hàng', icon: FileText },
        ];
      case 'ACCOUNTANT':
        return [
          { id: 'dashboard', label: 'Tổng Quan Đối Soát', icon: LayoutDashboard },
          { id: 'reconciliation', label: 'Đối Soát COD & Cước', icon: DollarSign },
          { id: 'shipments', label: 'Tra Cứu Vận Đơn', icon: Package },
          { id: 'three_ledgers', label: 'Báo Cáo Ba Sổ', icon: TrendingUp },
          { id: 'claims', label: 'Hồ Sơ Bồi Thường', icon: FileText },
        ];
      case 'WAREHOUSE':
        return [
          { id: 'returns', label: 'Tiếp Nhận Hàng Hoàn', icon: RotateCcw },
          { id: 'shipments', label: 'Tra Cứu Vận Đơn Kho', icon: Package },
          { id: 'claims', label: 'Báo Cáo Hàng Hư Hỏng', icon: FileText },
        ];
      case 'BACKOFFICE':
        return [
          { id: 'settings', label: 'Tích Hợp & Cổng Hãng', icon: Key },
          { id: 'admin_matrix', label: 'Ma Trận Năng Lực Hãng', icon: Settings },
          { id: 'admin_unmapped', label: 'Hàng Chờ Trạng Thái Lạ', icon: Database },
        ];
      case 'OWNER':
      default:
        return [
          { id: 'dashboard', label: 'Bàn Điều Khiển & 3 Sổ', icon: LayoutDashboard },
          { id: 'shipments', label: 'Quản Lý Vận Đơn', icon: Package },
          { id: 'exceptions', label: 'Hộp Việc Cứu Đơn', icon: AlertTriangle },
          { id: 'reconciliation', label: 'Đối Soát COD & Cước', icon: DollarSign },
          { id: 'returns', label: 'Quản Lý Nhập Hoàn', icon: RotateCcw },
        ];
    }
  };

  const defaultTab = getTabsForRole(currentRole).find(({ id }) =>
    targets.some(({ href }) => href === '/?view=' + id)
  );
  const routeTab = searchParams.get('view') || defaultTab?.id || 'dashboard';
  const [activeTab, setActiveTabState] = useState<string>(routeTab);
  useEffect(() => {
    // Existing tab content follows links, command selection and browser history.
    if (pathname === '/') Promise.resolve().then(() => setActiveTabState(routeTab));
  }, [pathname, routeTab]);
  const setActiveTab = (tab: string) => {
    setActiveTabState(tab);
    window.history.pushState(null, '', '/?view=' + encodeURIComponent(tab));
  };

  const [globalSearchOpen, setGlobalSearchOpen] = useState(false);
  const canCreateOrder = targets.some((target) => target.id === 'source-order-new');

  const shellPermissions = React.useContext(ShellPermissions);
  const noConsoleAccess = shellPermissions?.length === 0;

  // Ctrl/Cmd+K belongs to page navigation; preserve entity search on Shift+K.
  useEffect(() => {
    if (noConsoleAccess) return;
    const handleKey = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.shiftKey && event.key.toLowerCase() === 'k') {
        if (document.querySelector('dialog[open], [role="dialog"]')) return;
        event.preventDefault();
        setGlobalSearchOpen(true);
      }
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [noConsoleAccess]);

  const hasServerPerms = shellPermissions && shellPermissions.length > 0;
  const canViewTab = (required: string[]): boolean =>
    !hasServerPerms || required.some((perm) => shellPermissions.includes(perm));
  const isPlatformAdmin = String(currentRole) === 'PLATFORM_ADMIN';
  const forbiddenNoticeFor = (tab: string) => {
    // The shipments view opens the shipment section index, so it follows the same grants.
    if (tab === 'shipments' && !sectionDestination('shipments', targets)) {
      return { title: 'Không có quyền xem vận đơn', body: 'Liên hệ chủ shop để được cấp quyền.' };
    }
    if (tab === 'reconciliation' && !canViewTab(['reconciliation:run_review_audit'])) {
      return {
        title: 'Không có quyền truy cập đối soát',
        body: 'Tài khoản hiện tại không có quyền xem hoặc duyệt chênh lệch COD và cước phí.',
      };
    }
    if (tab === 'three_ledgers' && !canViewTab(['reconciliation:allocate_bank_receipt'])) {
      return {
        title: 'Không có quyền xem báo cáo ba sổ',
        body: 'Vui lòng liên hệ Chủ cửa hàng để được cấp quyền đối soát ngân hàng.',
      };
    }
    if (tab === 'claims' && !canViewTab(['claim:verify_submit'])) {
      return {
        title: 'Không có quyền quản lý khiếu nại',
        body: 'Tài khoản hiện tại chưa được cấp quyền lập và gửi hồ sơ bồi thường.',
      };
    }
    if (
      tab === 'settings' &&
      currentRole !== 'OWNER' &&
      !canViewTab(['iam:shop_config', 'iam:connect_observe_token', 'iam:shop_view'])
    ) {
      return {
        title: 'Không có quyền cài đặt cửa hàng',
        body: 'Chỉ Chủ cửa hàng hoặc tài khoản được cấp quyền cấu hình mới có thể truy cập mục này.',
      };
    }
    if ((tab === 'admin_matrix' || tab === 'admin_unmapped') && !isPlatformAdmin) {
      return {
        title: 'Khu vực chỉ dành cho quản trị hệ thống Ship Dễ',
        body: 'Tài khoản cửa hàng không có quyền truy cập cấu hình quản trị nền tảng.',
      };
    }
    return null;
  };
  const viewForbiddenNotice = forbiddenNoticeFor(activeTab);
  // A forbidden legacy view keeps its own notice; a permitted one opens the live screen.
  // Missing or stale grants arrive as [] while the shell recovers: wait for known grants
  // instead of treating the empty list as permissive.
  const grantsLoaded = grantsKnown && !noConsoleAccess;
  const openLegacyTarget =
    grantsLoaded && legacyTarget && !forbiddenNoticeFor(searchParams.get('view') ?? '')
      ? legacyTarget
      : null;
  useEffect(() => {
    if (isAuthenticated && !platformAdmin && openLegacyTarget) router.replace(openLegacyTarget);
  }, [isAuthenticated, platformAdmin, openLegacyTarget, router]);
  // During the single-tick localStorage restore, render nothing rather than a
  // login skeleton that could sit on screen while the user is not signed in.
  // BRAIN.md rule 4: a screen must never stay in a loading frame when the
  // user is not signed in. Once hydration ends, LoginView / RegisterView own
  // empty, validation, error, forbidden and success.
  if (isHydrating) return null;

  if (!isAuthenticated) {
    if (authMode === 'REGISTER') {
      return <RegisterView onSwitchToLogin={() => setAuthMode('LOGIN')} />;
    }
    return <LoginView onSwitchToRegister={() => setAuthMode('REGISTER')} />;
  }

  // The shell owns recovery when navigation is unavailable or has no grants.
  if (noConsoleAccess || platformAdmin || overviewTarget || openLegacyTarget) return null;

  // A view with no console content: either its live screen is still waiting for grants, or the
  // bookmark names nothing. Never a sample screen.
  const movedTarget = legacyDestination(activeTab, new URLSearchParams());

  const isReturns = activeTab === 'returns' && !viewForbiddenNotice;
  const toolbar = (
    <section
      aria-label="Thao tác vận hành"
      className={
        isReturns
          ? 'flex flex-wrap gap-2'
          : 'console-toolbar border-b border-(--border-subtle) bg-(--bg-card)'
      }
    >
      {/* Existing entity search: Ctrl/Cmd+Shift+K */}
      <button
        type="button"
        aria-label="Tìm vận đơn và đơn hàng"
        aria-keyshortcuts="Control+Shift+K Meta+Shift+K"
        title="Tìm vận đơn và đơn hàng (Ctrl hoặc Command Shift K)"
        onClick={() => setGlobalSearchOpen(true)}
        className="btn-secondary"
      >
        <Search className="size-4" aria-hidden="true" />
        <span>Tìm vận đơn</span>
      </button>

      {/* Scoped FEAT-SRC-02 handoff to /orders/ingestions (order:view_create) */}
      <OrderIngestionHandoffLink />

      {/* Manual orders are created on the real source-order form (order:view_create). */}
      {canCreateOrder && (
        <Link
          href="/orders/new"
          className={isReturns ? 'btn-secondary' : 'btn-primary'}
          title="Tạo đơn hàng thủ công"
        >
          <span>+ Tạo đơn hàng</span>
        </Link>
      )}

      {/* Settings (Full-Page View) */}
      {currentRole === 'OWNER' && activeTab !== 'settings' && (
        <button
          type="button"
          onClick={() => setActiveTab('settings')}
          className="btn-secondary"
          title="Cài đặt cửa hàng, nhân sự, kết nối hãng và bảo mật"
        >
          <Settings className="w-3.5 h-3.5" />
          <span>Cài đặt cửa hàng</span>
        </button>
      )}
    </section>
  );

  return (
    <div className="console-fill bg-(--bg-app) text-(--text-primary) selection:bg-(--primary) selection:text-white">
      <div className="console-fill">
        {!isReturns && toolbar}

        {/* Main Viewport */}
        <main
          className={isReturns ? 'console-page console-fill md:px-6!' : 'console-page console-fill'}
        >
          {viewForbiddenNotice ? (
            <div
              role="alert"
              className="modern-card p-6 text-center space-y-2 border-amber-200 bg-amber-50/60"
            >
              <h2 className="text-sm font-bold text-slate-900">{viewForbiddenNotice.title}</h2>
              <p className="text-xs text-slate-600">{viewForbiddenNotice.body}</p>
            </div>
          ) : activeTab === 'returns' ? (
            <ReturnScanTab focusKey={searchParams.toString()} secondaryActions={toolbar} />
          ) : movedTarget && !grantsLoaded ? (
            <div
              role="status"
              aria-label="Đang mở mục"
              className="h-28 rounded-lg bg-(--bg-subtle)"
            />
          ) : (
            <div className="modern-card p-6 space-y-3" data-testid="console-view-moved">
              <h2 className="text-sm font-bold">Mục này không còn trong bảng điều khiển cũ</h2>
              <p className="text-xs text-(--text-secondary)">
                Mở màn hình mới để xem số liệu thật của cửa hàng.
              </p>
              <Link href={movedTarget ?? '/dashboard'} className="btn-primary inline-flex">
                Mở màn hình mới
              </Link>
            </div>
          )}
        </main>
      </div>

      {/* Modern Footer */}
      {!isReturns && (
        <footer className="border-t border-[#EAE7E4] bg-white text-slate-500 text-xs py-4 px-4 sm:px-6">
          <div className="max-w-[1600px] mx-auto flex flex-col sm:flex-row justify-between items-center gap-2">
            <div className="flex flex-wrap justify-center items-center gap-2">
              <span className="font-bold text-slate-900">Ship Dễ Platform</span>
              <span>· Hệ thống điều hành & kiểm soát vận tải sau bán</span>
              <span className="text-slate-300">|</span>
              <span className="text-emerald-700 font-semibold flex items-center gap-1">
                <ShieldCheck className="w-4 h-4 text-emerald-600" />
                Tiền COD chuyển thẳng về tài khoản ngân hàng của Shop
              </span>
            </div>

            <div className="flex items-center gap-4 text-xs font-semibold text-slate-600">
              <span>Bảo mật dữ liệu khách hàng</span>
              <span>Phê duyệt tài chính 2 lớp</span>
              <span>Quét hoàn chống trùng</span>
            </div>
          </div>
        </footer>
      )}

      {/* Global Search Modal ⌘K (FEAT-COM-01) */}
      <GlobalSearchModal
        isOpen={globalSearchOpen}
        onClose={() => setGlobalSearchOpen(false)}
        onSelectResult={(item) => {
          setGlobalSearchOpen(false);
          // Entity results open their live screen, never a sample console tab.
          router.push(consoleResultDestination(item));
        }}
      />
    </div>
  );
}

'use client';

import React, { useState, useEffect } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useAuth } from '@/context/AuthContext';
import { ShellPermissions, ShellTargets } from '@/components/shell/AppShell';
import { overviewEntryRedirect } from '@/components/overview-entry';
import { LoginView } from '@/components/auth/LoginView';
import { RegisterView } from '@/components/auth/RegisterView';
import { landingPathForRole, takeSignIn } from '@/components/auth/landing';
import { UIExceptionItem, UIDiscrepancyItem, UIClaimItem } from '@/components/types';
import {
  MASTER_SHIPMENTS,
  MASTER_EXCEPTIONS,
  MASTER_DISCREPANCIES,
  MASTER_CLAIMS,
  getUnifiedMetrics,
  type UnifiedShipment,
} from '@/services/unifiedDataStore';

import { ShipmentListTab } from '@/components/ShipmentListTab';
import { ControlTowerTab } from '@/components/ControlTowerTab';
import { ThreeLedgersTab } from '@/components/ThreeLedgersTab';
import { ExceptionWorkboxTab } from '@/components/ExceptionWorkboxTab';
import { ReconciliationTab } from '@/components/ReconciliationTab';
import { ReturnScanTab } from '@/components/ReturnScanTab';
import { ClaimCasesTab } from '@/components/ClaimCasesTab';
import { AdminSystemTab } from '@/components/AdminSystemTab';
import { SettingsWorkspace } from '@/components/SettingsWorkspace';
import { UnifiedTrackingModal } from '@/components/UnifiedTrackingModal';
import { UploadStatementModal } from '@/components/UploadStatementModal';
import { CreateOrderModal } from '@/components/CreateOrderModal';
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
  X,
} from 'lucide-react';

export interface SearchActivationActions {
  setActiveTab: (tab: string) => void;
  setSelectedGlobalTracking: (code: string | null) => void;
  setSelectedOrderId: (id: string | null) => void;
  setSelectedOrderCode: (code: string | null) => void;
  setSelectedBatchId: (id: string | null) => void;
  setSelectedCaseId: (id: string | null) => void;
  setSelectedClaimId: (id: string | null) => void;
  setSelectedClaimCode: (code: string | null) => void;
  setSelectedDiscrepancyId: (id: string | null) => void;
  pushUrl?: (url: string) => void;
  showToast?: (message: string) => void;
}

export function handleSearchResultActivation(
  item: {
    id: string;
    type: string;
    code: string;
    url?: string;
    title?: string;
    metadata?: Record<string, unknown>;
  },
  actions: SearchActivationActions
) {
  // Follow result URL in browser history
  if (actions.pushUrl && item.url) {
    actions.pushUrl(item.url);
  } else if (typeof window !== 'undefined' && item.url) {
    window.history.pushState(null, '', item.url);
  }

  // Clear previous selections across all entity types so consecutive activations do not leave stale selections
  actions.setSelectedGlobalTracking(null);
  actions.setSelectedOrderId(null);
  actions.setSelectedOrderCode(null);
  actions.setSelectedBatchId(null);
  actions.setSelectedCaseId(null);
  actions.setSelectedClaimId(null);
  actions.setSelectedClaimCode(null);
  actions.setSelectedDiscrepancyId(null);

  if (item.type === 'WAYBILL') {
    actions.setSelectedGlobalTracking(item.code);
  } else if (item.type === 'ORDER') {
    actions.setActiveTab('shipments');
    actions.setSelectedOrderId(item.id);
    actions.setSelectedOrderCode(item.code);
  } else if (item.type === 'BATCH') {
    actions.setActiveTab('reconciliation');
    actions.setSelectedBatchId(item.id);
  } else if (item.type === 'CASE') {
    const isClaim =
      item.url?.startsWith('/claims/') ||
      Boolean(item.metadata && 'claim_type' in item.metadata) ||
      item.title?.toLowerCase().includes('bồi thường');
    if (isClaim) {
      actions.setActiveTab('claims');
      actions.setSelectedClaimId(item.id);
      actions.setSelectedClaimCode(item.code);
    } else {
      actions.setActiveTab('exceptions');
      actions.setSelectedCaseId(item.id);
    }
  } else if (item.type === 'TRANSACTION') {
    actions.setActiveTab('reconciliation');
    actions.setSelectedDiscrepancyId(item.id);
  }
}

export default function ShipDeConsoleApp() {
  const { user, isAuthenticated, isHydrating } = useAuth();
  const [authMode, setAuthMode] = useState<'LOGIN' | 'REGISTER'>('LOGIN');

  const searchParams = useSearchParams();
  const pathname = usePathname();
  const router = useRouter();
  const currentRole = user?.role || 'OWNER';
  const platformAdmin = isAuthenticated && String(user?.role) === 'PLATFORM_ADMIN';

  // A sign-in on this route opens the role's first page. Platform Admin has no shop
  // console here, so it always moves to the admin area instead of a 403 navigation.
  const targets = React.useContext(ShellTargets);
  useEffect(() => {
    if (isHydrating || !isAuthenticated) return;
    const signedIn = takeSignIn();
    if (platformAdmin) {
      router.replace(landingPathForRole(user?.role));
      return;
    }
    // A shop role only moves after sign-in when its shell actually grants /dashboard.
    if (signedIn && targets.some(({ href }) => href === '/dashboard')) router.replace('/dashboard');
  }, [isHydrating, isAuthenticated, platformAdmin, user?.role, router, targets]);
  // FEAT-COM-01: signed-in overview entry points open the scoped /dashboard; signed-out stays at /.
  const overviewTarget =
    pathname === '/' ? overviewEntryRedirect(searchParams.get('view'), targets) : null;
  useEffect(() => {
    if (isAuthenticated && overviewTarget) router.replace(overviewTarget);
  }, [isAuthenticated, overviewTarget, router]);
  const metrics = getUnifiedMetrics();

  // Role-based Navigation Tabs (Max 4-5 items per role)
  const getTabsForRole = (role: string) => {
    switch (role) {
      case 'OPS_CSKH':
        return [
          { id: 'dashboard', label: 'Tổng Quan CSKH', icon: LayoutDashboard },
          {
            id: 'exceptions',
            label: 'Hộp Việc Cứu Đơn',
            icon: AlertTriangle,
            count: metrics.openExceptionsCount,
            countType: 'risk',
          },
          { id: 'shipments', label: 'Tra Cứu Vận Đơn', icon: Package },
          {
            id: 'claims',
            label: 'Khiếu Nại Giao Hàng',
            icon: FileText,
            count: metrics.urgentClaimsCount,
            countType: 'warn',
          },
        ];
      case 'ACCOUNTANT':
        return [
          { id: 'dashboard', label: 'Tổng Quan Đối Soát', icon: LayoutDashboard },
          {
            id: 'reconciliation',
            label: 'Đối Soát COD & Cước',
            icon: DollarSign,
            count: metrics.openDiscrepanciesCount,
            countType: 'risk',
          },
          { id: 'shipments', label: 'Tra Cứu Vận Đơn', icon: Package },
          { id: 'three_ledgers', label: 'Báo Cáo Ba Sổ', icon: TrendingUp },
          {
            id: 'claims',
            label: 'Hồ Sơ Bồi Thường',
            icon: FileText,
            count: metrics.urgentClaimsCount,
            countType: 'warn',
          },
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
          {
            id: 'exceptions',
            label: 'Hộp Việc Cứu Đơn',
            icon: AlertTriangle,
            count: metrics.openExceptionsCount,
            countType: 'risk',
          },
          {
            id: 'reconciliation',
            label: 'Đối Soát COD & Cước',
            icon: DollarSign,
            count: metrics.openDiscrepanciesCount,
            countType: 'risk',
          },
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
  const [carrierGhnTier, setCarrierGhnTier] = useState<'L2' | 'L1'>('L2');

  const [exceptions, setExceptions] = useState<UIExceptionItem[]>(MASTER_EXCEPTIONS);
  const [discrepancies, setDiscrepancies] = useState<UIDiscrepancyItem[]>(MASTER_DISCREPANCIES);
  const [claims, setClaims] = useState<UIClaimItem[]>(MASTER_CLAIMS);

  // Deep search result selections (FEAT-COM-01)
  const [selectedOrderId, setSelectedOrderId] = useState<string | null>(null);
  const [selectedOrderCode, setSelectedOrderCode] = useState<string | null>(null);
  const [selectedBatchId, setSelectedBatchId] = useState<string | null>(null);
  const [selectedCaseId, setSelectedCaseId] = useState<string | null>(null);
  const [selectedClaimId, setSelectedClaimId] = useState<string | null>(null);
  const [selectedClaimCode, setSelectedClaimCode] = useState<string | null>(null);
  const [selectedDiscrepancyId, setSelectedDiscrepancyId] = useState<string | null>(null);

  // Modals
  const [createOrderOpen, setCreateOrderOpen] = useState(false);
  const [sessionCreatedShipments, setSessionCreatedShipments] = useState<{
    ownerKey: string;
    items: UnifiedShipment[];
  }>({ ownerKey: '', items: [] });
  const [uploadStatementOpen, setUploadStatementOpen] = useState(false);
  const [globalSearchOpen, setGlobalSearchOpen] = useState(false);
  const [selectedGlobalTracking, setSelectedGlobalTracking] = useState<string | null>(null);
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const showToast = (msg: string) => {
    setToastMessage(msg);
    setTimeout(() => setToastMessage(null), 4000);
  };

  const handleUpdateException = (updated: UIExceptionItem) => {
    setExceptions((prev) => prev.map((item) => (item.id === updated.id ? updated : item)));
  };

  const handleUpdateDiscrepancy = (updated: UIDiscrepancyItem) => {
    setDiscrepancies((prev) => prev.map((item) => (item.id === updated.id ? updated : item)));
  };

  const handleUpdateClaim = (updated: UIClaimItem) => {
    setClaims((prev) => prev.map((item) => (item.id === updated.id ? updated : item)));
  };

  const currentOwnerKey = `${user?.id ?? ''}:${user?.merchant_id ?? ''}`;
  const activeSessionShipments =
    currentOwnerKey !== ':' && sessionCreatedShipments.ownerKey === currentOwnerKey
      ? sessionCreatedShipments.items
      : [];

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
  const viewForbiddenNotice = (() => {
    if (activeTab === 'reconciliation' && !canViewTab(['reconciliation:run_review_audit'])) {
      return {
        title: 'Không có quyền truy cập đối soát',
        body: 'Tài khoản hiện tại không có quyền xem hoặc duyệt chênh lệch COD và cước phí.',
      };
    }
    if (activeTab === 'three_ledgers' && !canViewTab(['reconciliation:allocate_bank_receipt'])) {
      return {
        title: 'Không có quyền xem báo cáo ba sổ',
        body: 'Vui lòng liên hệ Chủ cửa hàng để được cấp quyền đối soát ngân hàng.',
      };
    }
    if (activeTab === 'claims' && !canViewTab(['claim:verify_submit'])) {
      return {
        title: 'Không có quyền quản lý khiếu nại',
        body: 'Tài khoản hiện tại chưa được cấp quyền lập và gửi hồ sơ bồi thường.',
      };
    }
    if (
      activeTab === 'settings' &&
      currentRole !== 'OWNER' &&
      !canViewTab(['iam:shop_config', 'iam:connect_observe_token', 'iam:shop_view'])
    ) {
      return {
        title: 'Không có quyền cài đặt cửa hàng',
        body: 'Chỉ Chủ cửa hàng hoặc tài khoản được cấp quyền cấu hình mới có thể truy cập mục này.',
      };
    }
    if ((activeTab === 'admin_matrix' || activeTab === 'admin_unmapped') && !isPlatformAdmin) {
      return {
        title: 'Khu vực chỉ dành cho quản trị hệ thống Ship Dễ',
        body: 'Tài khoản cửa hàng không có quyền truy cập cấu hình quản trị nền tảng.',
      };
    }
    return null;
  })();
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
  if (noConsoleAccess || platformAdmin) return null;
  // Do not flash the fixture-backed legacy overview while /dashboard loads.
  if (overviewTarget) return null;

  return (
    <div className="min-h-screen bg-[#FDFCFB] text-slate-900 flex flex-col justify-between font-sans selection:bg-[#c23807] selection:text-white">
      <div>
        {/* Global Toast Notification */}
        {toastMessage && (
          <div className="fixed bottom-5 right-5 z-50 bg-slate-900 text-white px-4 py-3 rounded-xl shadow-2xl border border-slate-700 text-xs font-semibold flex items-center gap-2.5 animate-in slide-in-from-bottom-2 duration-150">
            <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse" />
            <span>{toastMessage}</span>
            <button
              type="button"
              aria-label="Đóng thông báo"
              onClick={() => setToastMessage(null)}
              className="text-slate-400 hover:text-white font-bold ml-2"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        )}

        {/* Top Action Toolbar (no duplicate brand logo — AppShell owns topbar chrome) */}
        <section
          aria-label="Thao tác vận hành"
          className="border-b border-(--border-subtle) bg-(--bg-card)"
        >
          <div className="max-w-[1600px] mx-auto px-4 py-3">
            <div className="flex flex-wrap items-center gap-2">
              {/* Existing entity search: Ctrl/Cmd+Shift+K */}
              <button
                type="button"
                aria-label="Tìm vận đơn và đơn hàng"
                aria-keyshortcuts="Control+Shift+K Meta+Shift+K"
                title="Tìm vận đơn và đơn hàng (Ctrl hoặc Command Shift K)"
                onClick={() => setGlobalSearchOpen(true)}
                className="h-9 flex items-center gap-2 text-xs font-medium text-slate-700 bg-slate-50 hover:bg-slate-100 border border-slate-200 px-3 rounded-lg transition cursor-pointer"
              >
                <Search className="w-3.5 h-3.5 text-slate-500" />
                <span>Tìm vận đơn</span>
              </button>

              {/* Scoped FEAT-SRC-02 handoff to /orders/ingestions (order:view_create) */}
              <OrderIngestionHandoffLink />

              {/* Legacy order modal action for views without their own creation entry. */}
              {(currentRole === 'OWNER' || currentRole === 'OPS_CSKH') &&
                activeTab !== 'dashboard' &&
                activeTab !== 'shipments' && (
                  <button
                    type="button"
                    onClick={() => setCreateOrderOpen(true)}
                    className="btn-primary h-9 min-h-0 text-xs shrink-0 py-0 px-3.5"
                    title="Tạo đơn hàng thủ công và so sánh cước đa hãng"
                  >
                    <span>+ Tạo đơn hàng</span>
                  </button>
                )}

              {/* Settings (Full-Page View) */}
              {currentRole === 'OWNER' && activeTab !== 'settings' && (
                <button
                  type="button"
                  onClick={() => setActiveTab('settings')}
                  className="h-9 flex items-center gap-1.5 px-3 text-xs font-semibold rounded-lg border transition cursor-pointer bg-slate-50 text-slate-700 hover:bg-slate-100 border-slate-200"
                  title="Cài đặt cửa hàng, nhân sự, kết nối hãng và bảo mật"
                >
                  <Settings className="w-3.5 h-3.5" />
                  <span>Cài đặt cửa hàng</span>
                </button>
              )}
            </div>
          </div>
        </section>

        {/* Main Viewport */}
        <main className="min-w-0 max-w-[1600px] mx-auto px-4 sm:px-6 py-6">
          {viewForbiddenNotice ? (
            <div
              role="alert"
              className="modern-card p-6 text-center space-y-2 border-amber-200 bg-amber-50/60"
            >
              <h2 className="text-sm font-bold text-slate-900">{viewForbiddenNotice.title}</h2>
              <p className="text-xs text-slate-600">{viewForbiddenNotice.body}</p>
            </div>
          ) : (
            <>
              {activeTab === 'dashboard' && (
                <p className="mb-3 text-sm text-(--text-secondary)">
                  Bảng tổng quan này hiển thị số liệu minh họa.
                </p>
              )}

              {activeTab === 'dashboard' && (
                <ControlTowerTab
                  role={user?.role || 'OWNER'}
                  onNavigate={(tab) => setActiveTab(tab)}
                />
              )}

              {activeTab === 'shipments' && (
                <ShipmentListTab
                  onOpenTrackingModal={(code) => setSelectedGlobalTracking(code)}
                  onNavigateToTab={(tab) => setActiveTab(tab)}
                  onCreateOrder={() => setCreateOrderOpen(true)}
                  userRole={user?.role || 'OWNER'}
                  selectedOrderId={selectedOrderId}
                  selectedOrderCode={selectedOrderCode}
                  onClearSelection={() => {
                    setSelectedOrderId(null);
                    setSelectedOrderCode(null);
                  }}
                  sessionShipments={activeSessionShipments}
                />
              )}

              {activeTab === 'exceptions' && (
                <ExceptionWorkboxTab
                  exceptions={exceptions}
                  onUpdateException={handleUpdateException}
                  carrierGhnTier={carrierGhnTier}
                  selectedCaseId={selectedCaseId}
                  onClearSelection={() => setSelectedCaseId(null)}
                />
              )}

              {activeTab === 'reconciliation' && (
                <ReconciliationTab
                  discrepancies={discrepancies}
                  onUpdateDiscrepancy={handleUpdateDiscrepancy}
                  role={user?.role || 'OWNER'}
                  selectedBatchId={selectedBatchId}
                  selectedDiscrepancyId={selectedDiscrepancyId}
                  onClearBatchSelection={() => setSelectedBatchId(null)}
                  onClearDiscrepancySelection={() => setSelectedDiscrepancyId(null)}
                />
              )}

              {activeTab === 'three_ledgers' && <ThreeLedgersTab />}

              {activeTab === 'returns' && <ReturnScanTab />}

              {activeTab === 'claims' && (
                <ClaimCasesTab
                  claims={claims}
                  onUpdateClaim={handleUpdateClaim}
                  selectedClaimId={selectedClaimId}
                  selectedClaimCode={selectedClaimCode}
                  onClearSelection={() => {
                    setSelectedClaimId(null);
                    setSelectedClaimCode(null);
                  }}
                />
              )}

              {activeTab === 'settings' && (
                <SettingsWorkspace
                  key={searchParams.get('section') || 'stores'}
                  initialSection={
                    searchParams.get('section') === 'integrations' ? 'integrations' : undefined
                  }
                  onBackToDashboard={() => setActiveTab('dashboard')}
                  onToast={showToast}
                  carrierGhnTier={carrierGhnTier}
                  onToggleGhnTier={(t) => setCarrierGhnTier(t)}
                />
              )}

              {/* Backoffice System Management — strictly gated by viewForbiddenNotice */}
              {activeTab === 'admin_matrix' && <AdminSystemTab activeSection="carrier_matrix" />}

              {activeTab === 'admin_unmapped' && <AdminSystemTab activeSection="unmapped_queue" />}
            </>
          )}
        </main>
      </div>

      {/* Modern Footer */}
      <footer className="border-t border-[#EAE7E4] bg-white text-slate-500 text-xs py-4 px-4 sm:px-6 mt-12">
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

      {/* Global Search Modal ⌘K (FEAT-COM-01) */}
      <GlobalSearchModal
        isOpen={globalSearchOpen}
        onClose={() => setGlobalSearchOpen(false)}
        onSelectResult={(item) => {
          setGlobalSearchOpen(false);
          handleSearchResultActivation(item, {
            // Entity results already supply their own URL; preserve that deep link.
            setActiveTab: setActiveTabState,
            setSelectedGlobalTracking,
            setSelectedOrderId,
            setSelectedOrderCode,
            setSelectedBatchId,
            setSelectedCaseId,
            setSelectedClaimId,
            setSelectedClaimCode,
            setSelectedDiscrepancyId,
            showToast,
          });
        }}
      />

      {/* Statement Upload Modal */}
      <UploadStatementModal
        isOpen={uploadStatementOpen}
        onClose={() => setUploadStatementOpen(false)}
        onUploadComplete={(r) => {
          showToast(`Đã nạp sao kê: ${r.discrepancies_found} dòng lệch`);
          setActiveTab('reconciliation');
        }}
      />

      {/* Unified Tracking Modal */}
      {selectedGlobalTracking && (
        <UnifiedTrackingModal
          trackingCode={selectedGlobalTracking}
          onClose={() => setSelectedGlobalTracking(null)}
          onActionReattempt={() => setActiveTab('exceptions')}
          onActionClaim={() => setActiveTab('claims')}
        />
      )}

      {/* Manual Order Creation & Rate Comparison Modal */}
      <CreateOrderModal
        isOpen={createOrderOpen}
        onClose={() => setCreateOrderOpen(false)}
        onOrderCreated={(newOrder) => {
          setSessionCreatedShipments((prev) => ({
            ownerKey: currentOwnerKey,
            items: prev.ownerKey === currentOwnerKey ? [newOrder, ...prev.items] : [newOrder],
          }));
          showToast(
            `Đã tạo vận đơn mới ${newOrder.tracking_code} (${newOrder.carrier_code}) và gửi sang hãng.`
          );
          setActiveTab('shipments');
        }}
      />
    </div>
  );
}

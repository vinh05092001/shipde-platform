'use client';

import {
  activeBrowserReference,
  BROWSER_API,
  sessionFetch as fetch,
} from '@/lib/session-transport';
import React, { Suspense, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';

import {
  LayoutDashboard,
  Ellipsis,
  Store,
  History,
  KeyRound,
  Plus,
  Power,
  RefreshCw,
  Search,
  Shield,
} from 'lucide-react';
import { useAuth } from '@/context/AuthContext';
import { LIFECYCLE_LABEL, stateOf } from '@/features/shop-lifecycle/lifecycle';
import { EmptyState } from '@/components/ui/EmptyState';
import { PageHeader } from '@/components/ui/PageHeader';
import { SectionCard } from '@/components/ui/SectionCard';
import { StatCard } from '@/components/ui/StatCard';
import { FilterBar } from '@/components/ui/FilterBar';
import { StatusBadge } from '@/components/ui/StatusBadge';
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
} from '@/components/ui/dropdown-menu';
import { setShopSearch, shopSearchFromUrl } from './search-params';

export interface ShopRecord {
  id: string;
  name: string;
  code: string;
  status: string;
  /** FEAT-ADM-05 lifecycle state; older API answers carry only the status mirror. */
  lifecycle_state?: string;
  created_at: string;
  user_count?: number;
  owner?: {
    id: string;
    full_name: string;
    email: string | null;
    phone: string | null;
  } | null;
  users?: Array<{
    id: string;
    full_name: string;
    email: string | null;
    phone: string | null;
    role: string;
    status: string;
    email_verified_at: string | null;
    phone_verified_at: string | null;
  }>;
}

export interface CreatedShopSuccessData {
  merchant: { id: string; name: string; code: string; status: string; created_at: string };
  user: {
    id: string;
    merchant_id: string;
    full_name: string;
    email: string | null;
    phone: string | null;
    role: string;
    status: string;
    email_verified_at: string | null;
    phone_verified_at: string | null;
  };
  password_is_temporary: boolean;
}

export function validateShopForm(
  merchantName: string,
  email: string,
  phone: string,
  password?: string
): Record<string, string> {
  const errors: Record<string, string> = {};

  if (!merchantName.trim() || merchantName.trim().length < 2) {
    errors.merchant_name = 'Tên cửa hàng phải có ít nhất 2 ký tự';
  } else if (merchantName.trim().length > 255) {
    errors.merchant_name = 'Tên cửa hàng không được vượt quá 255 ký tự';
  }

  const trimmedEmail = email.trim();
  const trimmedPhone = phone.trim();

  if (!trimmedEmail && !trimmedPhone) {
    errors.email = 'Phải cung cấp ít nhất email hoặc số điện thoại';
    errors.phone = 'Phải cung cấp ít nhất email hoặc số điện thoại';
  }

  if (trimmedEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmedEmail)) {
    errors.email = 'Định dạng email không hợp lệ';
  }

  if (trimmedPhone) {
    if (/[^0-9+\s.-]/.test(trimmedPhone)) {
      errors.phone = 'Số điện thoại không hợp lệ theo định dạng Việt Nam';
    } else {
      const cleanDigits = trimmedPhone.replace(/[\s.-]/g, '');
      let normalized = cleanDigits;
      if (cleanDigits.startsWith('+84')) {
        normalized = `0${cleanDigits.slice(3)}`;
      } else if (cleanDigits.startsWith('84') && cleanDigits.length === 11) {
        normalized = `0${cleanDigits.slice(2)}`;
      }
      if (!/^0[35789][0-9]{8}$/.test(normalized)) {
        errors.phone = 'Số điện thoại không hợp lệ theo định dạng Việt Nam';
      }
    }
  }

  if (password && password.length < 8) {
    errors.password = 'Mật khẩu phải có độ dài tối thiểu 8 ký tự';
  }

  return errors;
}

export type ShopStatusFilter = 'all' | 'active' | 'restricted' | 'suspended' | 'closed';
export type ShopPeriodFilter = 'all' | '7d' | '30d';

const STATUS_FILTERS: ShopStatusFilter[] = ['all', 'active', 'restricted', 'suspended', 'closed'];
const PERIOD_FILTERS: Record<ShopPeriodFilter, string> = {
  all: 'Mọi lúc',
  '7d': '7 ngày',
  '30d': '30 ngày',
};
const PERIOD_DAYS: Record<ShopPeriodFilter, number> = { all: 0, '7d': 7, '30d': 30 };
const STATUS_TILE: Record<ShopStatusFilter, string> = {
  all: 'Tổng',
  active: 'Hoạt động',
  restricted: 'Hạn chế',
  suspended: 'Tạm khóa',
  closed: 'Đã đóng',
};

const SHOP_TONE = { ACTIVE: 'ok', RESTRICTED: 'warn', SUSPENDED: 'risk', CLOSED: 'risk' } as const;

export function ShopBadge({ lifecycle, status }: { lifecycle?: string; status: string }) {
  const state = stateOf(lifecycle, status);
  if (state) return <StatusBadge tone={SHOP_TONE[state]} label={LIFECYCLE_LABEL[state]} />;
  const code = lifecycle ?? status;
  return (
    <div className="min-w-0">
      <StatusBadge tone="neutral" label="Chưa xác định" />
      {/^[a-z][a-z_0-9]{0,39}$/i.test(code) && (
        <small className="block truncate font-mono text-(--text-muted)">{code}</small>
      )}
    </div>
  );
}

const SHOP_ACTIONS = [
  { path: 'lifecycle', label: 'Trạng thái hoạt động', icon: Power },
  { path: 'entitlements', label: 'Quyền dùng', icon: KeyRound },
  { path: 'security', label: 'Bảo mật', icon: Shield },
  { path: 'carrier-accounts', label: 'Kết nối hãng thay shop', icon: Store },
  { path: 'audit-logs', label: 'Xem nhật ký', icon: History },
] as const;

function ShopActions({ shop }: { shop: ShopRecord }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          className="btn-secondary inline-flex size-11 items-center justify-center p-0"
          aria-label={`Thao tác với ${shop.name}`}
        >
          <Ellipsis aria-hidden="true" size={18} />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {SHOP_ACTIONS.map(({ path, label, icon: Icon }) => (
          <DropdownMenuItem key={path} asChild>
            <Link className="min-h-11" href={`/admin/shops/${encodeURIComponent(shop.id)}/${path}`}>
              <Icon aria-hidden="true" />
              {label}
            </Link>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function parseStatusFilter(value: string | null): ShopStatusFilter {
  return STATUS_FILTERS.includes(value as ShopStatusFilter) ? (value as ShopStatusFilter) : 'all';
}

export function parsePeriodFilter(value: string | null): ShopPeriodFilter {
  return value === '7d' || value === '30d' ? value : 'all';
}

/** Client-side scope and period filters over the shops the API returned. */
export function filterShops(
  shops: ShopRecord[],
  status: ShopStatusFilter,
  period: ShopPeriodFilter,
  now: number = Date.now()
): ShopRecord[] {
  const since = period === 'all' ? null : now - PERIOD_DAYS[period] * 86_400_000;
  return shops.filter(
    (s) =>
      (status === 'all' ||
        (stateOf(s.lifecycle_state, s.status)?.toLowerCase() ?? s.status) === status) &&
      (since === null || new Date(s.created_at).getTime() >= since)
  );
}

export interface AdminShopsViewProps {
  isAuthenticated: boolean;
  user: any;
  isPlatformAdmin: boolean;
  isHydrating: boolean;
  shops: ShopRecord[];
  /** Server total for the current search; above shops.length the list is partial. */
  total?: number | null;
  isLoading: boolean;
  listError: string | null;
  searchQuery: string;
  appliedSearch?: string;
  setSearchQuery?: (q: string) => void;
  statusFilter?: ShopStatusFilter;
  setStatusFilter?: (s: ShopStatusFilter) => void;
  periodFilter?: ShopPeriodFilter;
  setPeriodFilter?: (p: ShopPeriodFilter) => void;
  onClearFilters?: () => void;
  updatedAt?: Date | null;
  onRefresh?: () => void;
}

export function AdminShopsForbidden({ refreshSession = false }: { refreshSession?: boolean }) {
  return (
    <main className="console-page console-stack sm:px-6!">
      <PageHeader
        icon={Store}
        title="Cửa hàng"
        description="Quản lý cửa hàng trên nền tảng Ship Dễ."
      />
      <EmptyState
        kind="forbidden"
        testId="state-forbidden"
        title="Không có quyền truy cập"
        description="Đăng nhập bằng tài khoản quản trị nền tảng để quản lý cửa hàng."
        action={
          <Link
            href="/"
            className="btn-secondary"
            onNavigate={(event) => {
              if (refreshSession) {
                event.preventDefault();
                window.location.assign('/');
              }
            }}
          >
            Đăng nhập
          </Link>
        }
      />
    </main>
  );
}

export function AdminShopsView({
  isAuthenticated,
  user,
  isPlatformAdmin,
  shops,
  total = null,
  isLoading,
  listError,
  searchQuery,
  appliedSearch = searchQuery,
  setSearchQuery,
  statusFilter = 'all',
  setStatusFilter,
  periodFilter = 'all',
  setPeriodFilter,
  onClearFilters,
  updatedAt = null,
  onRefresh,
}: AdminShopsViewProps) {
  const searchRef = useRef<HTMLInputElement>(null);
  // AC-ADMIN-15: signed-out or non-admin users see the forbidden state on first paint, before any skeleton.
  if (!isAuthenticated || !user || !isPlatformAdmin) return <AdminShopsForbidden />;

  const inPeriod = filterShops(shops, 'all', periodFilter);
  const visible = filterShops(inPeriod, statusFilter, 'all');
  const filtered = Boolean(searchQuery.trim()) || statusFilter !== 'all' || periodFilter !== 'all';
  const count = (s: ShopStatusFilter) => filterShops(inPeriod, s, 'all').length;
  // The API returns the newest rows only; status and period filter those rows, not every shop.
  const partial = total !== null && total > shops.length;
  const tileValue = (s: ShopStatusFilter) =>
    s === 'all' && periodFilter === 'all' && total !== null ? total : count(s);
  const tileLabel = (s: ShopStatusFilter) =>
    partial && (s !== 'all' || periodFilter !== 'all')
      ? `${STATUS_TILE[s]} (đã tải)`
      : STATUS_TILE[s];
  const clearFilters = () => {
    onClearFilters?.();
    searchRef.current?.focus();
  };

  return (
    <main className="console-page console-stack sm:px-6!">
      <PageHeader
        title="Cửa hàng"
        icon={Store}
        description="Tra cứu cửa hàng, chủ tài khoản và trạng thái hoạt động."
        secondaryActions={
          <Link href="/admin" className="btn-secondary" title="Tổng quan nền tảng">
            <LayoutDashboard aria-hidden="true" size={16} />
            <span className="max-sm:sr-only">Tổng quan nền tảng</span>
          </Link>
        }
        primaryAction={
          <Link href="/admin/shops/new" className="btn-primary">
            <Plus aria-hidden="true" size={16} />
            Tạo cửa hàng
          </Link>
        }
      />

      <div
        role="group"
        aria-label="Lọc theo trạng thái"
        className="grid snap-x auto-cols-36 grid-flow-col gap-3 overflow-x-auto p-1 *:snap-start md:auto-cols-auto md:grid-cols-5"
      >
        {STATUS_FILTERS.map((s) => {
          const value = tileValue(s);
          const state = stateOf(s.toUpperCase());
          const ready = !isLoading && !listError;
          return (
            <StatCard
              key={s}
              label={tileLabel(s)}
              value={ready ? value.toLocaleString('vi-VN') : '—'}
              tone={!ready || value === 0 ? 'neutral' : state ? SHOP_TONE[state] : 'brand'}
              pressed={statusFilter === s}
              onClick={() => setStatusFilter?.(s)}
            />
          );
        })}
      </div>

      <FilterBar
        idPrefix="shops"
        className="[&_.filter-bar-row]:flex-nowrap [&_.filter-bar-field:last-child]:max-w-36"
        label="Lọc cửa hàng"
        onClear={clearFilters}
        showClear={filtered || Boolean(appliedSearch)}
        fields={[
          {
            id: 'status',
            kind: 'select',
            chipOnly: true,
            label: 'Trạng thái',
            value: statusFilter === 'all' ? '' : statusFilter,
            options: STATUS_FILTERS.map((s) => ({
              value: s === 'all' ? '' : s,
              label: s === 'all' ? 'Tất cả' : tileLabel(s),
              count: !isLoading && !listError ? tileValue(s) : undefined,
            })),
          },
          {
            id: 'search',
            kind: 'search',
            label: 'Tìm cửa hàng',
            value: searchQuery,
            appliedValue: appliedSearch,
            renderControl: (id) => (
              <div className="filter-bar-search-box">
                <Search aria-hidden="true" size={16} />
                <input
                  id={id}
                  ref={searchRef}
                  type="search"
                  className="modern-input h-10 w-full rounded-md px-3"
                  placeholder="Tên hoặc mã cửa hàng"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery?.(e.target.value)}
                />
              </div>
            ),
          },
          {
            id: 'period',
            kind: 'select',
            label: 'Kỳ tạo',
            value: periodFilter === 'all' ? '' : periodFilter,
            allLabel: PERIOD_FILTERS.all,
            options: [
              { value: '7d', label: PERIOD_FILTERS['7d'] },
              { value: '30d', label: PERIOD_FILTERS['30d'] },
            ],
          },
        ]}
        onChange={(id, value) => {
          if (id === 'status') setStatusFilter?.(parseStatusFilter(value));
          if (id === 'period') setPeriodFilter?.(parsePeriodFilter(value));
          if (id === 'search') setSearchQuery?.(value);
        }}
      />

      <SectionCard
        title="Danh sách cửa hàng"
        flush
        description={
          updatedAt
            ? `Cập nhật lúc ${updatedAt.toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' })}`
            : 'Thông tin đăng ký và liên hệ của chủ cửa hàng.'
        }
        actions={
          <button
            type="button"
            onClick={onRefresh}
            disabled={isLoading}
            aria-label="Làm mới"
            title="Làm mới"
            className="btn-secondary inline-flex size-10 items-center justify-center p-0"
          >
            <RefreshCw aria-hidden="true" size={16} className={isLoading ? 'animate-spin' : ''} />
          </button>
        }
      >
        {partial && !isLoading && !listError && (
          <p
            data-testid="shops-partial-notice"
            role="note"
            className="bg-(--status-warn-bg) px-4 py-2 text-sm text-(--status-warn-text)"
          >
            Đang hiển thị {shops.length}/{total} cửa hàng mới nhất · trạng thái và kỳ chỉ lọc các
            dòng này
          </p>
        )}
        {listError ? (
          <EmptyState
            kind="error"
            variant="plain"
            testId="state-error"
            title="Không tải được danh sách cửa hàng."
            description="Thông tin cửa hàng vẫn được giữ nguyên."
            action={
              <button type="button" onClick={onRefresh} className="btn-secondary">
                Thử lại
              </button>
            }
          />
        ) : isLoading ? (
          <div data-testid="state-loading" role="status" className="space-y-3 p-4">
            <span className="sr-only">Đang tải danh sách cửa hàng</span>
            {[1, 2, 3].map((i) => (
              <div key={i} className="h-12 animate-pulse rounded-lg bg-(--bg-stripe)" />
            ))}
          </div>
        ) : visible.length === 0 ? (
          <EmptyState
            testId="state-empty"
            variant="plain"
            kind={filtered ? 'filtered' : 'first-use'}
            title={
              !filtered
                ? 'Chưa có cửa hàng'
                : partial
                  ? `Không có cửa hàng khớp bộ lọc trong ${shops.length} dòng đã tải`
                  : 'Không có cửa hàng khớp bộ lọc'
            }
            description={
              filtered
                ? 'Thay đổi từ khóa hoặc xóa bộ lọc để xem lại danh sách.'
                : 'Tạo cửa hàng đầu tiên để cấp tài khoản cho chủ cửa hàng.'
            }
            action={
              filtered ? (
                <button type="button" className="btn-secondary" onClick={clearFilters}>
                  Xóa bộ lọc
                </button>
              ) : (
                <Link href="/admin/shops/new" className="btn-secondary">
                  Tạo cửa hàng
                </Link>
              )
            }
          />
        ) : (
          <table
            data-testid="state-success"
            role="table"
            className="w-full table-fixed max-md:block"
          >
            <thead role="rowgroup" className="max-md:sr-only">
              <tr role="row">
                <th scope="col" className="px-4 py-3">
                  Cửa hàng
                </th>
                <th scope="col" className="px-4 py-3">
                  Chủ cửa hàng
                </th>
                <th scope="col" className="w-32 px-4 py-3">
                  Trạng thái
                </th>
                <th scope="col" className="w-32 px-4 py-3">
                  Ngày tạo
                </th>
                <th scope="col" className="w-20 px-2 py-3 text-right">
                  Thao tác
                </th>
              </tr>
            </thead>
            <tbody
              role="rowgroup"
              className="max-md:block max-md:divide-y max-md:divide-(--border-subtle)"
            >
              {visible.map((shop) => {
                const owner =
                  shop.owner ?? shop.users?.find((u) => u.role === 'OWNER') ?? shop.users?.[0];
                const contact = owner?.email || owner?.phone || '';
                return (
                  <tr
                    key={shop.id}
                    role="row"
                    className="max-md:grid max-md:grid-cols-2 max-md:items-center max-md:gap-2 max-md:p-4 max-md:*:border-0!"
                  >
                    <td role="cell" className="min-w-0 md:px-4 md:py-3">
                      <div className="truncate font-semibold" title={shop.name}>
                        {shop.name}
                      </div>
                      <div
                        className="truncate font-mono text-xs text-(--text-muted)"
                        title={shop.code}
                      >
                        {shop.code}
                      </div>
                    </td>
                    <td role="cell" className="min-w-0 max-md:row-start-2 md:px-4 md:py-3">
                      <div className="truncate" title={owner?.full_name}>
                        {owner?.full_name ?? 'Chưa gán'}
                      </div>
                      {contact && (
                        <div className="truncate text-xs text-(--text-muted)" title={contact}>
                          {contact}
                        </div>
                      )}
                    </td>
                    <td
                      role="cell"
                      className="max-md:col-start-2 max-md:row-start-1 max-md:justify-self-end md:px-4 md:py-3"
                    >
                      <ShopBadge lifecycle={shop.lifecycle_state} status={shop.status} />
                    </td>
                    <td
                      role="cell"
                      className="whitespace-nowrap tabular-nums text-(--text-secondary) max-md:row-start-3 md:px-4 md:py-3"
                    >
                      <span className="text-xs text-(--text-muted) md:hidden">Ngày tạo · </span>
                      {new Date(shop.created_at).toLocaleDateString('vi-VN', {
                        day: '2-digit',
                        month: '2-digit',
                        year: 'numeric',
                      })}
                    </td>
                    <td
                      role="cell"
                      className="text-right max-md:col-start-2 max-md:row-span-2 max-md:row-start-2 md:px-3 md:py-2"
                    >
                      <ShopActions shop={shop} />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </SectionCard>
    </main>
  );
}

type ShopListRequest = {
  token: string;
  adminId: string;
  revision: number;
  query: string;
};

type ShopListResult = ShopListRequest &
  (
    | { status: 'success'; shops: ShopRecord[]; total: number | null; loadedAt: Date }
    | { status: 'error' | 'forbidden' }
  );

function AdminShopsPageContent() {
  const { user, token, isAuthenticated, isHydrating } = useAuth();
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const urlQuery = shopSearchFromUrl(params);
  const statusFilter = parseStatusFilter(params.get('status'));
  const periodFilter = parsePeriodFilter(params.get('period'));

  const isPlatformAdmin = Boolean(user && (user.role as string) === 'PLATFORM_ADMIN');
  const adminId = isAuthenticated && isPlatformAdmin ? user?.id : undefined;
  const [listResult, setListResult] = useState<ShopListResult | null>(null);
  const [revision, setRevision] = useState(0);
  const [draft, setDraft] = useState(urlQuery);
  const [syncedQuery, setSyncedQuery] = useState(urlQuery);
  // Back/forward navigation changes the URL query: show it in the search box.
  const searchTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  if (syncedQuery !== urlQuery) {
    setSyncedQuery(urlQuery);
    if (draft.trim() !== urlQuery) setDraft(urlQuery);
  }

  const hrefFor = (next: URLSearchParams) => {
    const qs = next.toString();
    return qs ? `${pathname}?${qs}` : pathname;
  };
  // The URL we last asked for, until the router catches up: quick successive filter changes and
  // a late search debounce build on it instead of on stale params. Timers read both refs when they
  // fire, never a closure from the render where the user typed.
  const pendingQuery = useRef<string | null>(null);
  const paramsKey = params.toString();
  const latestParamsKey = useRef(paramsKey);
  useEffect(() => {
    latestParamsKey.current = paramsKey;
    if (pendingQuery.current === paramsKey) pendingQuery.current = null;
  }, [paramsKey]);
  useEffect(() => {
    // Back/forward replaces whatever we had asked for.
    const dropPending = () => {
      pendingQuery.current = null;
      clearTimeout(searchTimer.current);
      setDraft(shopSearchFromUrl(new URLSearchParams(window.location.search)));
    };
    window.addEventListener('popstate', dropPending);
    return () => window.removeEventListener('popstate', dropPending);
  }, []);
  const currentParams = () => new URLSearchParams(pendingQuery.current ?? latestParamsKey.current);
  const go = (next: URLSearchParams, mode: 'push' | 'replace') => {
    const key = next.toString();
    if (key === currentParams().toString()) return;
    pendingQuery.current = key;
    router[mode](hrefFor(next), { scroll: false });
  };
  const setParam = (key: string, value: string) => {
    const next = currentParams();
    if (value && value !== 'all') next.set(key, value);
    else next.delete(key);
    go(next, 'push');
  };

  // Debounce in the handler, reading the URL when the timer fires, so a clear or a filter click
  // in between is never overwritten by stale params.
  const updateSearch = (value: string) => {
    setDraft(value);
    clearTimeout(searchTimer.current);
    searchTimer.current = setTimeout(() => {
      const next = currentParams();
      setShopSearch(next, value);
      go(next, 'replace');
    }, 300);
  };
  useEffect(() => () => clearTimeout(searchTimer.current), []);

  const currentListResult =
    listResult?.token === token &&
    listResult?.adminId === adminId &&
    listResult.revision === revision &&
    listResult.query === urlQuery
      ? listResult
      : null;

  useEffect(() => {
    if (!token || !adminId) return;
    const controller = new AbortController();
    const { signal } = controller;
    const request = { token, adminId, revision, query: urlQuery };
    const loadShops = async () => {
      try {
        const response = await fetch(
          (activeBrowserReference(token)
            ? `${BROWSER_API}/api/v1/admin/shops?`
            : '/api/admin/shops?') + new URLSearchParams({ search: urlQuery, limit: '100' }),
          {
            headers: { Accept: 'application/json', Authorization: 'Bearer ' + token },
            signal,
          }
        );
        if (response.status === 401 || response.status === 403) {
          if (!signal.aborted) setListResult({ ...request, status: 'forbidden' });
          return;
        }
        if (!response.ok) {
          if (!signal.aborted) setListResult({ ...request, status: 'error' });
          return;
        }
        const json = await response.json();
        if (signal.aborted) return;
        const shops = json?.data?.shops;
        const total = json?.data?.total;
        setListResult(
          Array.isArray(shops)
            ? {
                ...request,
                status: 'success',
                shops,
                total: Number.isInteger(total) ? total : null,
                loadedAt: new Date(),
              }
            : { ...request, status: 'error' }
        );
      } catch {
        if (!signal.aborted) setListResult({ ...request, status: 'error' });
      }
    };
    void loadShops();
    return () => controller.abort();
  }, [adminId, revision, urlQuery, token]);

  return (
    <AdminShopsView
      isAuthenticated={isAuthenticated}
      user={user}
      isPlatformAdmin={Boolean(adminId) && currentListResult?.status !== 'forbidden'}
      isHydrating={isHydrating}
      shops={currentListResult?.status === 'success' ? currentListResult.shops : []}
      total={currentListResult?.status === 'success' ? currentListResult.total : null}
      isLoading={!currentListResult}
      listError={
        currentListResult?.status === 'error' ? 'Không tải được danh sách cửa hàng.' : null
      }
      searchQuery={draft}
      appliedSearch={urlQuery}
      setSearchQuery={updateSearch}
      statusFilter={statusFilter}
      setStatusFilter={(s) => setParam('status', s)}
      periodFilter={periodFilter}
      setPeriodFilter={(p) => setParam('period', p)}
      onClearFilters={() => {
        clearTimeout(searchTimer.current);
        setDraft('');
        go(new URLSearchParams(), 'push');
      }}
      updatedAt={currentListResult?.status === 'success' ? currentListResult.loadedAt : null}
      onRefresh={() => setRevision((r) => r + 1)}
    />
  );
}

export default function AdminShopsPage() {
  return (
    <Suspense fallback={null}>
      <AdminShopsPageContent />
    </Suspense>
  );
}

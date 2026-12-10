'use client';

import React, { Suspense, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { motion, useReducedMotion } from 'framer-motion';
import {
  AlertTriangle,
  History,
  KeyRound,
  Plus,
  Power,
  RefreshCw,
  Search,
  Shield,
  ShieldAlert,
} from 'lucide-react';
import { useAuth } from '@/context/AuthContext';
import { LifecycleBadge, stateOf } from '@/features/shop-lifecycle/lifecycle';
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

function statusBadge(status: string): { label: string; tone: string } {
  if (status === 'active') return { label: 'Hoạt động', tone: 'badge-ok' };
  if (status === 'suspended') return { label: 'Tạm khóa', tone: 'badge-warn' };
  return { label: status, tone: 'badge-info' };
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
  setSearchQuery?: (q: string) => void;
  statusFilter?: ShopStatusFilter;
  setStatusFilter?: (s: ShopStatusFilter) => void;
  periodFilter?: ShopPeriodFilter;
  setPeriodFilter?: (p: ShopPeriodFilter) => void;
  onClearFilters?: () => void;
  updatedAt?: Date | null;
  onRefresh?: () => void;
}

export function AdminShopsForbidden() {
  return (
    <main className="flex min-h-96 items-center justify-center p-4">
      <div
        data-testid="state-forbidden"
        className="modern-card w-full max-w-sm rounded-xl p-6 text-center"
      >
        <ShieldAlert
          aria-hidden="true"
          className="mx-auto mb-3 h-10 w-10 text-(--status-risk-text)"
        />
        <h1 className="mb-4 text-xl font-bold">Không có quyền truy cập</h1>
        <Link
          href="/"
          className="btn-primary inline-flex h-10 w-full items-center justify-center rounded-lg px-4"
        >
          Đăng nhập
        </Link>
      </div>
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
  setSearchQuery,
  statusFilter = 'all',
  setStatusFilter,
  periodFilter = 'all',
  setPeriodFilter,
  onClearFilters,
  updatedAt = null,
  onRefresh,
}: AdminShopsViewProps) {
  const reduceMotion = useReducedMotion();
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
    <main className="mx-auto max-w-7xl space-y-5 px-4 py-6 sm:px-6">
      <header className="flex flex-wrap items-center gap-3">
        <h1 className="mr-auto text-2xl font-bold tracking-tight">Cửa hàng</h1>
        <Link href="/admin" className="btn-secondary">
          Tổng quan nền tảng
        </Link>
        <label className="relative w-full sm:w-64">
          <span className="sr-only">Tìm cửa hàng</span>
          <Search
            aria-hidden="true"
            className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-(--text-muted)"
          />
          <input
            ref={searchRef}
            type="search"
            value={searchQuery}
            onChange={(e) => setSearchQuery?.(e.target.value)}
            placeholder="Tên hoặc mã"
            className="input h-10 w-full rounded-lg pl-9 pr-3"
          />
        </label>
        <select
          aria-label="Kỳ tạo"
          value={periodFilter}
          onChange={(e) => setPeriodFilter?.(parsePeriodFilter(e.target.value))}
          className="input h-10 w-auto rounded-lg px-3"
        >
          {Object.entries(PERIOD_FILTERS).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
        {updatedAt && (
          <span className="text-xs text-(--text-muted)">
            {updatedAt.toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' })}
          </span>
        )}
        <button
          type="button"
          onClick={() => onRefresh?.()}
          disabled={isLoading}
          aria-label="Làm mới"
          title="Làm mới"
          className="btn-secondary inline-flex h-10 w-10 items-center justify-center rounded-lg p-0"
        >
          <RefreshCw aria-hidden="true" className={`h-4 w-4 ${isLoading ? 'animate-spin' : ''}`} />
        </button>
        <Link
          href="/admin/shops/new"
          className="btn-primary inline-flex h-10 items-center gap-2 rounded-lg px-4"
        >
          <Plus aria-hidden="true" className="h-4 w-4" />
          Tạo cửa hàng
        </Link>
      </header>

      <div
        className="grid grid-cols-2 gap-3 sm:grid-cols-5"
        role="group"
        aria-label="Lọc theo trạng thái"
      >
        {STATUS_FILTERS.map((s) => (
          <button
            key={s}
            type="button"
            aria-pressed={statusFilter === s}
            onClick={() => setStatusFilter?.(s)}
            className={`modern-card rounded-xl p-4 text-left ${statusFilter === s ? 'outline-2 outline-(--primary)' : ''}`}
          >
            <span className="block text-xs font-medium text-(--text-secondary)">
              {tileLabel(s)}
            </span>
            <span className="block text-3xl font-bold tabular-nums">
              {isLoading ? '–' : tileValue(s)}
            </span>
          </button>
        ))}
      </div>

      {partial && !isLoading && !listError && (
        <p
          data-testid="shops-partial-notice"
          role="note"
          className="rounded-lg border border-(--status-warn-border) bg-(--status-warn-bg) px-3 py-2 text-sm text-(--status-warn-text)"
        >
          Đang hiển thị {shops.length}/{total} cửa hàng mới nhất · trạng thái và kỳ chỉ lọc các dòng
          này
        </p>
      )}

      {listError ? (
        <div
          data-testid="state-error"
          role="alert"
          className="flex items-center gap-3 rounded-xl border border-(--status-risk-border) bg-(--status-risk-bg) p-4 text-sm text-(--status-risk-text)"
        >
          <AlertTriangle aria-hidden="true" className="h-5 w-5 shrink-0" />
          <span className="mr-auto">{listError}</span>
          <button type="button" onClick={onRefresh} className="btn-secondary h-9 rounded-lg px-3">
            Thử lại
          </button>
        </div>
      ) : isLoading ? (
        <div
          data-testid="state-loading"
          role="status"
          className="modern-card space-y-3 rounded-xl p-4"
        >
          <span className="sr-only">Đang tải danh sách cửa hàng</span>
          {[1, 2, 3].map((i) => (
            <div key={i} className="h-12 animate-pulse rounded-lg bg-slate-100" />
          ))}
        </div>
      ) : visible.length === 0 ? (
        <div data-testid="state-empty" className="modern-card rounded-xl p-10 text-center">
          <p className="mb-4 font-semibold">
            {!filtered
              ? 'Chưa có cửa hàng'
              : partial
                ? `Không có cửa hàng khớp bộ lọc trong ${shops.length} dòng đã tải`
                : 'Không có cửa hàng khớp bộ lọc'}
          </p>
          {filtered ? (
            <button
              type="button"
              onClick={clearFilters}
              className="btn-secondary h-10 rounded-lg px-4"
            >
              Xóa bộ lọc
            </button>
          ) : (
            <Link
              href="/admin/shops/new"
              className="btn-primary inline-flex h-10 items-center rounded-lg px-4"
            >
              Tạo cửa hàng
            </Link>
          )}
        </div>
      ) : (
        <div data-testid="state-success" className="modern-card overflow-hidden rounded-xl">
          <div className="overflow-x-auto">
            <table role="table" className="w-full text-sm max-md:block md:min-w-160">
              <thead
                role="rowgroup"
                className="bg-slate-50 text-left text-xs font-semibold text-(--text-secondary) max-md:sr-only"
              >
                <tr role="row">
                  <th scope="col" className="px-4 py-3">
                    Cửa hàng
                  </th>
                  <th scope="col" className="px-4 py-3">
                    Chủ shop
                  </th>
                  <th scope="col" className="px-4 py-3">
                    Trạng thái
                  </th>
                  <th scope="col" className="px-4 py-3">
                    Ngày tạo
                  </th>
                  <th scope="col" className="px-4 py-3 text-right">
                    Thao tác
                  </th>
                </tr>
              </thead>
              <tbody role="rowgroup" className="divide-y divide-(--border-subtle) max-md:block">
                {visible.map((s, i) => {
                  const owner = s.owner || s.users?.find((u) => u.role === 'OWNER') || s.users?.[0];
                  const badge = statusBadge(s.status);
                  const lifecycle = stateOf(s.lifecycle_state, s.status);
                  return (
                    <motion.tr
                      key={s.id}
                      initial={reduceMotion ? false : { opacity: 0, y: 4 }}
                      animate={{ opacity: 1, y: 0 }}
                      transition={{ duration: 0.2, ease: 'easeOut', delay: Math.min(i, 10) * 0.02 }}
                      role="row"
                      className="hover:bg-slate-50 max-md:grid max-md:grid-cols-2 max-md:gap-3 max-md:p-4"
                    >
                      <td role="cell" className="min-w-0 wrap-anywhere md:px-4 md:py-3">
                        <div className="font-semibold">{s.name}</div>
                        <div className="font-mono text-xs text-(--text-muted)">{s.code}</div>
                      </td>
                      <td role="cell" className="min-w-0 wrap-anywhere md:px-4 md:py-3">
                        <span
                          aria-hidden="true"
                          className="block text-xs text-(--text-muted) md:hidden"
                        >
                          Chủ shop
                        </span>
                        {owner ? (
                          <>
                            <div>{owner.full_name}</div>
                            <div className="text-xs text-(--text-muted)">
                              {owner.email || owner.phone}
                            </div>
                          </>
                        ) : (
                          <span className="text-(--text-muted)">Chưa gán</span>
                        )}
                      </td>
                      <td role="cell" className="md:px-4 md:py-3">
                        {lifecycle ? (
                          <LifecycleBadge state={lifecycle} />
                        ) : (
                          <span className={`${badge.tone} inline-flex rounded-full px-2 py-0.5`}>
                            {badge.label}
                          </span>
                        )}
                      </td>
                      <td
                        role="cell"
                        className="tabular-nums text-(--text-secondary) md:px-4 md:py-3"
                      >
                        <span
                          aria-hidden="true"
                          className="block text-xs text-(--text-muted) md:hidden"
                        >
                          Ngày tạo
                        </span>
                        {new Date(s.created_at).toLocaleDateString('vi-VN')}
                      </td>
                      <td role="cell" className="max-md:col-span-2 md:px-4 md:py-3">
                        <div className="flex flex-wrap gap-2 md:justify-end">
                          <Link
                            href={`/admin/shops/${encodeURIComponent(s.id)}/lifecycle`}
                            aria-label={`Trạng thái hoạt động của ${s.name}`}
                            className="btn-secondary inline-flex h-9 items-center gap-1.5 rounded-lg px-3 text-xs"
                          >
                            <Power aria-hidden="true" className="h-3.5 w-3.5" />
                            Trạng thái
                          </Link>
                          <Link
                            href={`/admin/shops/${encodeURIComponent(s.id)}/entitlements`}
                            className="btn-secondary inline-flex h-9 items-center gap-1.5 rounded-lg px-3 text-xs"
                          >
                            <KeyRound aria-hidden="true" className="h-3.5 w-3.5" />
                            Quyền dùng
                          </Link>
                          <Link
                            href={`/admin/shops/${encodeURIComponent(s.id)}/security`}
                            className="btn-secondary inline-flex h-9 items-center gap-1.5 rounded-lg px-3 text-xs"
                          >
                            <Shield aria-hidden="true" className="h-3.5 w-3.5" />
                            Bảo mật
                          </Link>
                          <Link
                            href={`/admin/shops/${encodeURIComponent(s.id)}/audit-logs`}
                            className="btn-secondary inline-flex h-9 items-center gap-1.5 rounded-lg px-3 text-xs"
                          >
                            <History aria-hidden="true" className="h-3.5 w-3.5" />
                            Xem nhật ký
                          </Link>
                        </div>
                      </td>
                    </motion.tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}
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
          '/api/admin/shops?' + new URLSearchParams({ search: urlQuery, limit: '100' }),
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

'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { CheckCircle2, Lock, RefreshCw, Warehouse as WarehouseIcon } from 'lucide-react';
import type { CreateWarehouseInput, UpdateWarehouseInput } from '@shipde/contracts';
import { WarehouseManagementView } from '@/components/WarehouseManagementView';
import { useAuth } from '@/context/AuthContext';
import { ShopBulkStatus } from '@/features/shop-bulk-status/ShopBulkStatus';
import { WarehouseListPager } from './WarehouseListPager';
import { useWarehouseList } from './useWarehouseList';
import { WarehouseSavedViews } from './WarehouseSavedViews';
import { COLUMN_LABELS, warehouseColumnValue, type WarehouseColumn } from './saved-views';

export interface WarehouseMutations {
  onCreate: (input: CreateWarehouseInput) => Promise<void>;
  onUpdate: (id: string, input: UpdateWarehouseInput) => Promise<void>;
  onSetDefault: (id: string) => Promise<void>;
  onActivate: (id: string) => Promise<void>;
  onDeactivate: (id: string) => Promise<void>;
}

const PANEL = 'rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-card)] p-5 space-y-3';
const ACTION =
  'inline-flex min-h-10 items-center gap-2 rounded-lg bg-[var(--primary)] px-4 text-sm font-semibold text-white hover:bg-[var(--primary-hover)] focus:outline-none focus:ring-2 focus:ring-[var(--primary)] focus:ring-offset-2';

/** After a committed change the write stands even when the list cannot be shown. */
function SavedNote({ saved }: { saved: boolean }) {
  if (!saved) return null;
  return (
    <p
      data-testid="warehouse-list-saved"
      className="flex items-center gap-2 text-sm font-semibold text-[var(--text-primary)]"
    >
      <CheckCircle2 aria-hidden className="h-4 w-4" />
      Thay đổi kho hàng đã được lưu.
    </p>
  );
}

function Reference({ id }: { id: string | null }) {
  if (!id) return null;
  return (
    <p className="text-xs text-[var(--text-muted)]">
      Mã tra cứu: <span className="font-mono">{id}</span>
    </p>
  );
}

function WarehousePageHeader() {
  return (
    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 bg-white p-5 rounded-2xl border border-slate-200/80 shadow-xs">
      <div className="flex items-center gap-3">
        <div className="w-10 h-10 rounded-xl bg-orange-100 text-orange-600 flex items-center justify-center shrink-0">
          <WarehouseIcon aria-hidden className="w-5 h-5" />
        </div>
        <div>
          <h1 className="text-base font-bold text-slate-800">Quản lý Chi nhánh &amp; Kho hàng</h1>
          <p className="text-xs text-slate-500">
            Thiết lập địa chỉ lấy hàng, địa chỉ hoàn, lịch lấy hàng và cấu hình in nhãn bưu gửi
          </p>
        </div>
      </div>
    </div>
  );
}

/**
 * SCR-WH-01 warehouse list driven by the server (FEAT-COM-02 B1, AC-COM-02-11): status filter,
 * sort, page size and page steps each send a request; rows and the total come from the answer.
 */
export function WarehouseListPanel({
  canEdit,
  canBulkEdit,
  scopedWarehouses,
  mutations,
}: {
  canEdit: boolean;
  canBulkEdit: boolean;
  scopedWarehouses: string[] | null;
  mutations: WarehouseMutations;
}) {
  const { query, view, setQuery, reload } = useWarehouseList();
  const { token, logout } = useAuth();
  const [layout, setLayout] = useState<{ token: string; columns: WarehouseColumn[] } | null>(null);
  const columns = token && layout?.token === token ? layout.columns : null;
  const changeColumns = (next: WarehouseColumn[] | null) =>
    setLayout(token && next ? { token, columns: next } : null);

  if (view.kind === 'forbidden') {
    return (
      <div className="space-y-6">
        <WarehousePageHeader />
        <section data-testid="warehouse-list-forbidden" role="alert" className={PANEL}>
          <h2 className="flex items-center gap-2 text-sm font-semibold text-[var(--text-primary)]">
            <Lock aria-hidden className="h-4 w-4" />
            Bạn không có quyền xem danh sách kho hàng
          </h2>
          <SavedNote saved={view.saved} />
          <p className="text-sm text-[var(--text-secondary)]">
            {view.saved
              ? 'Liên hệ chủ shop để được cấp quyền hoặc phạm vi kho hàng.'
              : 'Liên hệ chủ shop để được cấp quyền hoặc phạm vi kho hàng. Không có dữ liệu nào bị thay đổi.'}
          </p>
          <Reference id={view.correlationId} />
        </section>
      </div>
    );
  }

  if (view.kind === 'error') {
    const session = view.reason === 'session';
    const switched = view.reason === 'switched';
    const unchanged = view.saved ? '' : ' Không có dữ liệu nào bị thay đổi.';
    const title = session
      ? 'Phiên đăng nhập đã hết hạn'
      : switched
        ? 'Tài khoản đã thay đổi ở tab khác'
        : 'Không tải được danh sách kho hàng';
    const detail = session
      ? view.saved
        ? 'Đăng nhập lại rồi mở lại trang này để xem danh sách mới nhất.'
        : `Đăng nhập lại rồi mở lại trang này.${unchanged}`
      : switched
        ? `Tải lại trang để tiếp tục với tài khoản đang đăng nhập.${unchanged}`
        : view.saved
          ? 'Chưa tải lại được danh sách kho hàng sau thay đổi. Kiểm tra kết nối rồi tải lại danh sách.'
          : 'Danh sách kho hàng không bị thay đổi. Kiểm tra kết nối rồi thử lại.';
    return (
      <div className="space-y-6">
        <WarehousePageHeader />
        <section data-testid="warehouse-list-error" role="alert" className={PANEL}>
          <h2 className="text-sm font-semibold text-[var(--text-primary)]">{title}</h2>
          <SavedNote saved={view.saved} />
          <p className="text-sm text-[var(--text-secondary)]">{detail}</p>
          <Reference id={view.correlationId} />
          {session ? (
            // The 401 already signed out; signing out again keeps `/` on the login form whatever happened since.
            <Link href="/" data-testid="warehouse-list-sign-in" onClick={logout} className={ACTION}>
              Đăng nhập
            </Link>
          ) : switched ? (
            // A plain full-page load of this URL picks up the newer login; it never signs out.
            <a href="" data-testid="warehouse-list-reload-page" className={ACTION}>
              <RefreshCw aria-hidden className="h-4 w-4" />
              Tải lại trang
            </a>
          ) : (
            <button
              type="button"
              data-testid="warehouse-list-retry"
              onClick={() => reload()}
              className={ACTION}
            >
              <RefreshCw aria-hidden className="h-4 w-4" />
              {view.saved ? 'Tải lại danh sách' : 'Thử lại'}
            </button>
          )}
        </section>
      </div>
    );
  }

  // Each committed change reloads the current page, so rows and the total stay the server's.
  const thenReload =
    <A extends unknown[]>(run: (...args: A) => Promise<void>) =>
    async (...args: A) => {
      await run(...args);
      reload(true);
    };

  const loading = view.kind === 'loading';
  const total = view.kind === 'ready' ? view.page.total : null;
  return (
    <div className="space-y-4">
      {token && (
        <WarehouseSavedViews
          key={token}
          token={token}
          query={query}
          columns={columns}
          onColumnsChange={changeColumns}
          onApply={(saved) => {
            changeColumns(saved.columns);
            setQuery(saved.query);
          }}
          onSessionExpired={logout}
        />
      )}
      <ShopBulkStatus
        entity="warehouses"
        rows={view.kind === 'ready' ? view.page.rows : undefined}
        allowed={canBulkEdit}
        reload={reload}
      >
        <WarehouseManagementView
          warehouses={view.kind === 'ready' ? view.page.rows : []}
          loading={loading}
          canEdit={canEdit}
          scopedWarehouses={scopedWarehouses}
          onRefresh={() => reload()}
          onCreate={thenReload(mutations.onCreate)}
          onUpdate={thenReload(mutations.onUpdate)}
          onSetDefault={thenReload(mutations.onSetDefault)}
          onActivate={thenReload(mutations.onActivate)}
          onDeactivate={thenReload(mutations.onDeactivate)}
          renderFields={
            columns
              ? (warehouse) => (
                  <dl className="space-y-2 text-sm">
                    {columns.map((column) => (
                      <div key={column} className="grid min-w-0 grid-cols-2 gap-2">
                        <dt className="text-[var(--text-secondary)]">{COLUMN_LABELS[column]}</dt>
                        <dd className="break-words font-medium">
                          {warehouseColumnValue(warehouse, column)}
                        </dd>
                      </div>
                    ))}
                  </dl>
                )
              : undefined
          }
          serverList={{
            status: query.status,
            canBulkEdit,
            onStatusChange: (status) => setQuery({ status }),
            // Only an unfiltered empty answer means the shop has no warehouse yet.
            shopEmpty: query.status === 'ALL' && total === 0,
          }}
        />
      </ShopBulkStatus>
      <WarehouseListPager query={query} total={total} busy={loading} onChange={setQuery} />
    </div>
  );
}

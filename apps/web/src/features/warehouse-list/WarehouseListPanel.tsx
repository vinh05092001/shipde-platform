'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { RefreshCw } from 'lucide-react';
import { LocationRecovery, locationQueryFields } from '@/components/LocationList';
import { DEFAULT_QUERY, PAGE_SIZES, SORT_OPTIONS, type WarehouseSort } from './list-query';
import type { CreateWarehouseInput, UpdateWarehouseInput } from '@shipde/contracts';
import { WarehouseManagementView } from '@/components/WarehouseManagementView';
import { useAuth } from '@/context/AuthContext';
import { ShopBulkStatus } from '@/features/shop-bulk-status/ShopBulkStatus';
import { WarehouseListPager } from './WarehouseListPager';
import { useWarehouseList } from './useWarehouseList';
import { WarehouseSavedViews } from './WarehouseSavedViews';
import { type WarehouseColumn } from './saved-views';

export interface WarehouseMutations {
  onCreate: (input: CreateWarehouseInput) => Promise<void>;
  onUpdate: (id: string, input: UpdateWarehouseInput) => Promise<void>;
  onSetDefault: (id: string) => Promise<void>;
  onActivate: (id: string) => Promise<void>;
  onDeactivate: (id: string) => Promise<void>;
}

/**
 * SCR-WH-01 warehouse list driven by the server (FEAT-COM-02 B1, AC-COM-02-11): status filter,
 * sort, page size and page steps each send a request; rows and the total come from the answer.
 */
export function WarehouseListPanel({
  headerExtra,
  canEdit,
  canBulkEdit,
  scopedWarehouses,
  mutations,
}: {
  headerExtra?: React.ReactNode;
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
      <LocationRecovery
        kind="warehouse"
        forbidden
        saved={view.saved}
        reference={view.correlationId}
        title="Bạn không có quyền xem danh sách kho hàng"
        description={
          view.saved
            ? 'Liên hệ chủ shop để được cấp quyền hoặc phạm vi kho hàng.'
            : 'Liên hệ chủ shop để được cấp quyền hoặc phạm vi kho hàng. Không có dữ liệu nào bị thay đổi.'
        }
        action={
          <Link href="/" className="btn-secondary">
            Về tổng quan
          </Link>
        }
        extra={headerExtra}
      />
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
      <LocationRecovery
        kind="warehouse"
        saved={view.saved}
        reference={view.correlationId}
        title={title}
        description={detail}
        extra={headerExtra}
        action={
          session ? (
            // The 401 already signed out; signing out again keeps `/` on the login form whatever happened since.
            <Link
              href="/"
              data-testid="warehouse-list-sign-in"
              onClick={logout}
              className="btn-secondary"
            >
              Đăng nhập
            </Link>
          ) : switched ? (
            // A plain full-page load of this URL picks up the newer login; it never signs out.
            <a href="" data-testid="warehouse-list-reload-page" className="btn-secondary">
              <RefreshCw aria-hidden className="h-4 w-4" />
              Tải lại trang
            </a>
          ) : (
            <button
              type="button"
              data-testid="warehouse-list-retry"
              onClick={() => reload()}
              className="btn-secondary"
            >
              <RefreshCw aria-hidden className="h-4 w-4" />
              {view.saved ? 'Tải lại danh sách' : 'Thử lại'}
            </button>
          )
        }
      />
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
          visibleColumns={columns}
          headerExtra={headerExtra}
          controls={{
            fields: locationQueryFields(query.sort, query.limit, SORT_OPTIONS, PAGE_SIZES, loading),
            change: (id, value) =>
              setQuery(
                id === 'sort'
                  ? { sort: value as WarehouseSort }
                  : { limit: Number(value || DEFAULT_QUERY.limit) }
              ),
            clear: () => setQuery(DEFAULT_QUERY),
            savedViews: token && (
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
            ),
            pager: (
              <WarehouseListPager query={query} total={total} busy={loading} onChange={setQuery} />
            ),
          }}
          serverList={{
            status: query.status,
            total,
            canBulkEdit,
            onStatusChange: (status) => setQuery({ status }),
            // Only an unfiltered empty answer means the shop has no warehouse yet.
            shopEmpty: query.status === 'ALL' && total === 0,
          }}
        />
      </ShopBulkStatus>
    </div>
  );
}

'use client';

import React from 'react';
import Link from 'next/link';
import { Lock, RefreshCw } from 'lucide-react';
import type { CreateWarehouseInput, UpdateWarehouseInput } from '@shipde/contracts';
import { WarehouseManagementView } from '@/components/WarehouseManagementView';
import { WarehouseListPager } from './WarehouseListPager';
import { useWarehouseList } from './useWarehouseList';

export interface WarehouseMutations {
  onCreate: (input: CreateWarehouseInput) => Promise<void>;
  onUpdate: (id: string, input: UpdateWarehouseInput) => Promise<void>;
  onSetDefault: (id: string) => Promise<void>;
  onActivate: (id: string) => Promise<void>;
  onDeactivate: (id: string) => Promise<void>;
}

const PANEL = 'rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-card)] p-5 space-y-3';

function Reference({ id }: { id: string | null }) {
  if (!id) return null;
  return (
    <p className="text-xs text-[var(--text-muted)]">
      Mã tra cứu: <span className="font-mono">{id}</span>
    </p>
  );
}

/**
 * SCR-WH-01 warehouse list driven by the server (FEAT-COM-02 B1, AC-COM-02-11): status filter,
 * sort, page size and page steps each send a request; rows and the total come from the answer.
 */
export function WarehouseListPanel({
  canEdit,
  scopedWarehouses,
  mutations,
}: {
  canEdit: boolean;
  scopedWarehouses: string[] | null;
  mutations: WarehouseMutations;
}) {
  const { query, view, setQuery, reload } = useWarehouseList();

  if (view.kind === 'forbidden') {
    return (
      <section data-testid="warehouse-list-forbidden" role="alert" className={PANEL}>
        <h2 className="flex items-center gap-2 text-sm font-semibold text-[var(--text-primary)]">
          <Lock aria-hidden className="h-4 w-4" />
          Bạn không có quyền xem danh sách kho hàng
        </h2>
        <p className="text-sm text-[var(--text-secondary)]">
          Liên hệ chủ shop để được cấp quyền hoặc phạm vi kho hàng. Không có dữ liệu nào bị thay
          đổi.
        </p>
        <Reference id={view.correlationId} />
      </section>
    );
  }

  if (view.kind === 'error') {
    return (
      <section data-testid="warehouse-list-error" role="alert" className={PANEL}>
        <h2 className="text-sm font-semibold text-[var(--text-primary)]">
          {view.reason === 'session'
            ? 'Phiên đăng nhập đã hết hạn'
            : 'Không tải được danh sách kho hàng'}
        </h2>
        <p className="text-sm text-[var(--text-secondary)]">
          {view.reason === 'session'
            ? 'Đăng nhập lại rồi mở lại trang này. Không có dữ liệu nào bị thay đổi.'
            : 'Danh sách kho hàng không bị thay đổi. Kiểm tra kết nối rồi thử lại.'}
        </p>
        <Reference id={view.correlationId} />
        {view.reason === 'session' ? (
          <Link
            href="/"
            className="inline-flex min-h-10 items-center rounded-lg bg-[var(--primary)] px-4 text-sm font-semibold text-white hover:bg-[var(--primary-hover)] focus:outline-none focus:ring-2 focus:ring-[var(--primary)] focus:ring-offset-2"
          >
            Đăng nhập
          </Link>
        ) : (
          <button
            type="button"
            data-testid="warehouse-list-retry"
            onClick={reload}
            className="inline-flex min-h-10 items-center gap-2 rounded-lg bg-[var(--primary)] px-4 text-sm font-semibold text-white hover:bg-[var(--primary-hover)] focus:outline-none focus:ring-2 focus:ring-[var(--primary)] focus:ring-offset-2"
          >
            <RefreshCw aria-hidden className="h-4 w-4" />
            Thử lại
          </button>
        )}
      </section>
    );
  }

  // Each committed change reloads the current page, so rows and the total stay the server's.
  const thenReload =
    <A extends unknown[]>(run: (...args: A) => Promise<void>) =>
    async (...args: A) => {
      await run(...args);
      reload();
    };

  const loading = view.kind === 'loading';
  return (
    <div className="space-y-4">
      <WarehouseManagementView
        warehouses={view.kind === 'ready' ? view.page.rows : []}
        loading={loading}
        canEdit={canEdit}
        scopedWarehouses={scopedWarehouses}
        onRefresh={reload}
        onCreate={thenReload(mutations.onCreate)}
        onUpdate={thenReload(mutations.onUpdate)}
        onSetDefault={thenReload(mutations.onSetDefault)}
        onActivate={thenReload(mutations.onActivate)}
        onDeactivate={thenReload(mutations.onDeactivate)}
        serverList={{ status: query.status, onStatusChange: (status) => setQuery({ status }) }}
      />
      <WarehouseListPager
        query={query}
        total={view.kind === 'ready' ? view.page.total : null}
        busy={loading}
        onChange={setQuery}
      />
    </div>
  );
}

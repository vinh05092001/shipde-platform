'use client';

import { ShopBulkStatus } from '@/features/shop-bulk-status/ShopBulkStatus';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { CheckCircle2, Lock, RefreshCw } from 'lucide-react';
import type { Branch, CreateBranchInput, UpdateBranchInput } from '@shipde/contracts';
import { BranchManagementView } from '@/components/BranchManagementView';
import { useAuth } from '@/context/AuthContext';
import { SavedViews } from '@/features/saved-list-views/SavedViews';
import { branchSavedViews, type BranchColumn } from './branch-saved-views';
import { BranchListPager } from './BranchListPager';
import { useBranchList } from './useBranchList';

export interface BranchMutations {
  onCreate: (input: CreateBranchInput) => Promise<void>;
  onUpdate: (id: string, input: UpdateBranchInput) => Promise<void>;
  onActivate: (id: string) => Promise<void>;
  onDeactivate: (id: string) => Promise<void>;
}

const PANEL = 'rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-card)] p-5 space-y-3';
const ACTION =
  'inline-flex min-h-10 items-center gap-2 rounded-lg bg-[var(--primary)] px-4 text-sm font-semibold text-white hover:bg-[var(--primary-hover)] focus:outline-none focus:ring-2 focus:ring-[var(--primary)] focus:ring-offset-2';

/** After a committed change the write stands even when the list cannot be shown (D12.4). */
function SavedNote({ saved }: { saved: boolean }) {
  if (!saved) return null;
  return (
    <p
      data-testid="branch-list-saved"
      className="flex items-center gap-2 text-sm font-semibold text-[var(--text-primary)]"
    >
      <CheckCircle2 aria-hidden className="h-4 w-4" />
      Thay đổi chi nhánh đã được lưu.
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

/**
 * SCR-WH-01 branch list driven by the server (FEAT-COM-02 B3, AC-COM-02-11): status tabs, sort,
 * page size and page steps each send a request; rows, the total and edit rights come from the
 * answer.
 */
export function BranchListPanel({
  scopedStores,
  mutations,
  onViewActivity,
  onListLoaded,
}: {
  scopedStores: string[] | null;
  mutations: BranchMutations;
  /** Opens a branch's activity history (FEAT-COM-07). */
  onViewActivity?: (branch: Branch) => void;
  /** Runs after each answered page, so an open activity history is read again (FEAT-COM-07). */
  onListLoaded?: () => void;
}) {
  const { logout, token } = useAuth();
  const [display, setDisplay] = useState<{ token: string; columns: BranchColumn[] } | null>(null);
  const columns = display && display.token === token ? display.columns : null;
  const changeColumns = (next: BranchColumn[] | null) =>
    setDisplay(next && token ? { token, columns: next } : null);
  const { query, view, setQuery, reload } = useBranchList();
  const loaded = view.kind === 'ready' ? view.page : null;
  useEffect(() => {
    if (loaded) onListLoaded?.();
  }, [loaded, onListLoaded]);

  if (view.kind === 'forbidden') {
    return (
      <section data-testid="branch-list-forbidden" role="alert" className={PANEL}>
        <h2 className="flex items-center gap-2 text-sm font-semibold text-[var(--text-primary)]">
          <Lock aria-hidden className="h-4 w-4" />
          Bạn không có quyền xem danh sách chi nhánh
        </h2>
        <SavedNote saved={view.saved} />
        <p className="text-sm text-[var(--text-secondary)]">
          {view.saved
            ? 'Liên hệ chủ shop để được cấp quyền hoặc phạm vi chi nhánh.'
            : 'Liên hệ chủ shop để được cấp quyền hoặc phạm vi chi nhánh. Không có dữ liệu nào bị thay đổi.'}
        </p>
        <Reference id={view.correlationId} />
      </section>
    );
  }

  if (view.kind === 'error') {
    const session = view.reason === 'session';
    const detail = session
      ? view.saved
        ? 'Đăng nhập lại rồi mở lại trang này để xem danh sách mới nhất.'
        : 'Đăng nhập lại rồi mở lại trang này. Không có dữ liệu nào bị thay đổi.'
      : view.saved
        ? 'Chưa tải lại được danh sách chi nhánh sau thay đổi. Kiểm tra kết nối rồi tải lại danh sách.'
        : 'Danh sách chi nhánh không bị thay đổi. Kiểm tra kết nối rồi thử lại.';
    return (
      <section data-testid="branch-list-error" role="alert" className={PANEL}>
        <h2 className="text-sm font-semibold text-[var(--text-primary)]">
          {session ? 'Phiên đăng nhập đã hết hạn' : 'Không tải được danh sách chi nhánh'}
        </h2>
        <SavedNote saved={view.saved} />
        <p className="text-sm text-[var(--text-secondary)]">{detail}</p>
        <Reference id={view.correlationId} />
        {session ? (
          // Signing out alone would leave this page asking again; the login form lives at `/`.
          <Link href="/" data-testid="branch-list-sign-in" onClick={logout} className={ACTION}>
            Đăng nhập lại
          </Link>
        ) : (
          <button
            type="button"
            data-testid="branch-list-retry"
            onClick={() => reload()}
            className={ACTION}
          >
            <RefreshCw aria-hidden className="h-4 w-4" />
            {view.saved ? 'Tải lại danh sách' : 'Thử lại'}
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
      reload(true);
    };

  const page = view.kind === 'ready' ? view.page : null;
  return (
    <div className="space-y-4">
      {token && (
        <SavedViews
          key={token}
          config={branchSavedViews}
          token={token}
          query={query}
          columns={columns}
          onColumnsChange={changeColumns}
          onApply={(view) => {
            changeColumns(view.columns);
            setQuery(view.query);
          }}
          onSessionExpired={logout}
        />
      )}
      <ShopBulkStatus
        entity="branches"
        rows={page?.rows}
        allowed={page?.canEdit ?? false}
        reload={reload}
      >
        <BranchManagementView
          branches={page?.rows ?? []}
          loading={!page}
          canEdit={page?.canEdit ?? false}
          scopedStores={scopedStores}
          onRefresh={() => reload()}
          onCreate={thenReload(mutations.onCreate)}
          onUpdate={thenReload(mutations.onUpdate)}
          onActivate={thenReload(mutations.onActivate)}
          onDeactivate={thenReload(mutations.onDeactivate)}
          onViewActivity={onViewActivity}
          visibleColumns={columns}
          serverList={{
            status: query.status,
            total: page?.total ?? null,
            onStatusChange: (status) => setQuery({ status }),
          }}
        />
      </ShopBulkStatus>
      <BranchListPager query={query} total={page?.total ?? null} busy={!page} onChange={setQuery} />
    </div>
  );
}

'use client';

import Link from 'next/link';
import { CorrelationId } from '@/components/notifications/StatePanels';
import { EmptyState } from '@/components/ui/EmptyState';
import { FilterBar } from '@/components/ui/FilterBar';
import { SectionCard } from '@/components/ui/SectionCard';
import { StatCard } from '@/components/ui/StatCard';
import type { AccountOptionsState } from '@/features/carriers/accounts/CarrierAccountPicker';
import { LABEL, ThresholdAccountField } from './ThresholdAccountField';
import { ThresholdVersions } from './ThresholdVersions';
import type { useThresholdList } from './useThresholdList';

const FORBIDDEN_LINKS = [
  { href: '/reconciliation/rates/versions', label: 'Về phiên bản bảng giá' },
  { href: '/dashboard', label: 'Về trang tổng quan' },
];

export function ThresholdVersionsSection({
  accounts,
  list,
  busyAction,
  handleApprove,
}: {
  accounts: AccountOptionsState;
  list: ReturnType<typeof useThresholdList>;
  busyAction: boolean;
  handleApprove: (id: string) => void;
}) {
  const {
    listState,
    accountFilter,
    setAccountFilter,
    appliedAccountFilter,
    filterError,
    triggerReload,
    clearListFilter,
    handleFilterSubmit,
  } = list;
  const visible = listState.kind === 'ready' ? listState.items : [];
  const approvedCount = visible.filter((item) => item.status === 'APPROVED').length;
  const draftCount = visible.length - approvedCount;

  return (
    <>
      {listState.kind === 'ready' && (
        <div className="grid gap-3 sm:grid-cols-3">
          <StatCard
            label="Phiên bản đang hiển thị"
            value={visible.length}
            tone={visible.length ? 'info' : 'neutral'}
          />
          <StatCard
            label="Bản nháp đang hiển thị"
            value={draftCount}
            tone={draftCount ? 'warn' : 'neutral'}
          />
          <StatCard
            label="Đã duyệt đang hiển thị"
            value={approvedCount}
            tone={approvedCount ? 'ok' : 'neutral'}
          />
        </div>
      )}

      <SectionCard title="Phiên bản" description="Các phiên bản mới nhất theo tài khoản hãng.">
        <div className="space-y-4">
          <FilterBar
            label="Lọc danh sách phiên bản"
            idPrefix="settlement-thresholds"
            fields={[]}
            onChange={() => {}}
            onClear={clearListFilter}
            onSubmit={handleFilterSubmit}
          >
            <div className="min-w-0 flex-1 basis-48 space-y-1">
              <label htmlFor="filter-threshold-account" className={LABEL}>
                Lọc theo tài khoản hãng
              </label>
              <ThresholdAccountField
                state={accounts}
                id="filter-threshold-account"
                value={accountFilter}
                onChange={setAccountFilter}
                emptyLabel="Tất cả tài khoản"
              />
            </div>
            <button type="submit" className="btn-secondary">
              Lọc phiên bản
            </button>
            {(accountFilter || appliedAccountFilter) && (
              <button type="button" onClick={clearListFilter} className="btn-secondary">
                Xóa bộ lọc
              </button>
            )}
          </FilterBar>

          {filterError && (
            <p role="alert" className="text-sm font-medium text-(--status-risk-text)">
              {filterError}
            </p>
          )}
          {listState.kind === 'loading' && (
            <p role="status" className="text-sm text-(--text-secondary)">
              Đang tải phiên bản ngưỡng…
            </p>
          )}
          {listState.kind === 'forbidden' && (
            <>
              <EmptyState
                variant="plain"
                kind="forbidden"
                testId="state-forbidden"
                title="Bạn không có quyền xem nội dung này (403)"
                description="Vai trò của bạn chưa được cấp quyền xem chính sách ngưỡng chuyển khoản."
                action={
                  <div className="flex flex-wrap justify-center gap-2">
                    {FORBIDDEN_LINKS.map(({ href, label }) => (
                      <Link key={href} href={href} className="btn-secondary">
                        {label}
                      </Link>
                    ))}
                  </div>
                }
              />
              <CorrelationId disclosure value={listState.correlationId} />
            </>
          )}
          {listState.kind === 'error' && (
            <>
              <EmptyState
                variant="plain"
                kind="error"
                testId="state-error"
                title="Không thể tải danh sách ngưỡng chuyển khoản"
                description={listState.message}
                action={
                  <button type="button" className="btn-secondary" onClick={triggerReload}>
                    Thử lại
                  </button>
                }
              />
              <CorrelationId disclosure value={listState.correlationId} />
            </>
          )}
          {listState.kind === 'ready' &&
            (visible.length ? (
              <ThresholdVersions
                items={visible}
                accounts={accounts}
                busy={busyAction}
                onApprove={(id) => void handleApprove(id)}
              />
            ) : (
              <EmptyState
                variant="plain"
                title="Chưa có ngưỡng chuyển khoản."
                testId="thresholds-empty"
                action={
                  <a href="#threshold-account-id" className="btn-secondary">
                    Tạo bản nháp
                  </a>
                }
              />
            ))}
        </div>
      </SectionCard>
    </>
  );
}

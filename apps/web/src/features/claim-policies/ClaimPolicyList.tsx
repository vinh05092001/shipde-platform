'use client';

import React, { useState } from 'react';
import { AlertTriangle } from 'lucide-react';
import { EmptyState } from '@/components/ui/EmptyState';
import { FilterBar } from '@/components/ui/FilterBar';
import { SectionCard } from '@/components/ui/SectionCard';
import {
  CorrelationId,
  ErrorPanel,
  ForbiddenPanel,
  LoadingPanel,
} from '@/components/notifications/StatePanels';
import { CARRIERS, CATEGORIES, PAGE_SIZE, type ClaimPolicyFilters } from './claim-policies-api';
import { ClaimPolicyCreate } from './ClaimPolicyCreate';
import { CARRIER_LABEL, CATEGORY_LABEL } from './labels';
import { ClaimPolicyRow } from './ClaimPolicyRow';
import { screenOwner } from './session-request';
import { NO_FILTERS, useClaimPolicies } from './useClaimPolicies';

/** SCR-RATE-01 claim policy tab: list (FEAT-CLP-01 Slice B1) and create draft (Slice B2). */
export function ClaimPolicyList({
  token,
  onSessionInvalid,
}: {
  token: string;
  /** Receives the 401 correlation id, which the page keeps beside its sign-in panel. */
  onSessionInvalid: (correlationId: string) => void;
}) {
  // The full owner (token AND shop) this screen mounted for: every request and every create outcome
  // is bound to it, so a shop switch under the same token never feeds this screen (D22).
  const [owner] = useState(() => screenOwner(token));
  const { filters, setFilters, page, setPage, retry, loading, data, error } = useClaimPolicies(
    owner,
    onSessionInvalid
  );
  const filtered = filters.carrier !== '' || filters.category !== '';
  const items = data?.items ?? [];

  // The create part is mounted in every state, so a list 403 (say, after a create with an unknown
  // outcome) never unmounts a held command, its warning or its retry (D22).
  const create = (
    <ClaimPolicyCreate
      owner={owner}
      onSessionInvalid={onSessionInvalid}
      onWritten={retry}
      offerNew={error?.kind !== 'forbidden'}
    />
  );
  if (error?.kind === 'forbidden') {
    return (
      <div className="space-y-4">
        {create}
        <ForbiddenPanel
          message={error.message}
          correlationId={error.correlationId}
          links={[{ href: '/', label: 'Về bảng điều khiển' }]}
        />
      </div>
    );
  }
  const clearFilters = () => setFilters(NO_FILTERS);
  let emptyTitle = 'Chưa có phiên bản chính sách khiếu nại nào';
  if (page > 1) emptyTitle = 'Trang này không còn phiên bản nào';
  else if (filtered) emptyTitle = 'Không có phiên bản nào khớp bộ lọc';

  return (
    <div className="space-y-4">
      {create}
      <FilterBar
        idPrefix="claim-policy-filter"
        label="Lọc chính sách khiếu nại"
        fields={[]}
        onChange={() => undefined}
        onClear={clearFilters}
      >
        <label className="flex flex-col gap-1 text-sm font-semibold">
          Hãng vận chuyển
          <select
            className="modern-input"
            value={filters.carrier}
            onChange={(event) =>
              setFilters({
                ...filters,
                carrier: event.target.value as ClaimPolicyFilters['carrier'],
              })
            }
          >
            <option value="">Tất cả hãng</option>
            {CARRIERS.map((code) => (
              <option key={code} value={code}>
                {CARRIER_LABEL[code]}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-sm font-semibold">
          Loại khiếu nại
          <select
            className="modern-input"
            value={filters.category}
            onChange={(event) =>
              setFilters({
                ...filters,
                category: event.target.value as ClaimPolicyFilters['category'],
              })
            }
          >
            <option value="">Tất cả loại</option>
            {CATEGORIES.map((code) => (
              <option key={code} value={code}>
                {CATEGORY_LABEL[code]}
              </option>
            ))}
          </select>
        </label>
        {filtered && (
          <button type="button" className="btn-secondary" onClick={clearFilters}>
            Xoá bộ lọc
          </button>
        )}
      </FilterBar>

      {loading ? (
        <LoadingPanel label="Đang tải chính sách khiếu nại" />
      ) : error?.kind === 'replaced' ? (
        // Another tab replaced the token: its newer sign-in is kept and nothing more is sent.
        <section
          role="alert"
          data-testid="state-session-replaced"
          className="modern-card space-y-3 p-6"
        >
          <h2 className="font-semibold">Phiên này đã được thay bằng một lần đăng nhập khác</h2>
          <p className="text-sm text-(--text-secondary)">Tải lại trang để tiếp tục.</p>
          <CorrelationId disclosure value={error.correlationId} />
        </section>
      ) : error?.kind === 'validation' ? (
        <section role="alert" data-testid="state-validation" className="modern-card space-y-3 p-6">
          <h2 className="flex items-center gap-2 font-semibold">
            <AlertTriangle aria-hidden="true" className="h-5 w-5 text-(--status-warn-text)" />
            Không áp dụng được bộ lọc
          </h2>
          <p className="text-sm text-(--text-secondary)">{error.message}</p>
          <CorrelationId disclosure value={error.correlationId} />
          <button type="button" className="btn-secondary" onClick={clearFilters}>
            Xoá bộ lọc và tải lại
          </button>
        </section>
      ) : error ? (
        <ErrorPanel title="Không tải được chính sách khiếu nại" error={error} onRetry={retry} />
      ) : items.length === 0 ? (
        <EmptyState
          testId="state-empty"
          kind={filtered ? 'filtered' : 'first-use'}
          title={emptyTitle}
          description="Mỗi phiên bản ghi hạn khiếu nại, bằng chứng bắt buộc và nguồn hợp đồng của một hãng."
        >
          {page > 1 && (
            <button type="button" className="btn-secondary" onClick={() => setPage(page - 1)}>
              Về trang trước
            </button>
          )}
          {page === 1 && filtered && (
            <button type="button" className="btn-secondary" onClick={clearFilters}>
              Xoá bộ lọc
            </button>
          )}
        </EmptyState>
      ) : (
        <SectionCard flush className="min-w-0 lg:overflow-x-auto">
          <table className="modern-table max-lg:block" data-testid="policy-table" role="table">
            <caption className="sr-only">Các phiên bản chính sách khiếu nại, trang {page}</caption>
            <thead className="max-lg:sr-only">
              <tr>
                <th scope="col">Hãng</th>
                <th scope="col">Loại khiếu nại</th>
                <th scope="col">Phiên bản</th>
                <th scope="col">Trạng thái</th>
                <th scope="col">Hạn khiếu nại</th>
                <th scope="col">Hiệu lực</th>
                <th scope="col">
                  <span className="sr-only">Chi tiết</span>
                </th>
              </tr>
            </thead>
            <tbody className="max-lg:block">
              {items.map((policy) => (
                <ClaimPolicyRow key={policy.id} policy={policy} />
              ))}
            </tbody>
          </table>
        </SectionCard>
      )}

      <nav aria-label="Phân trang" className="flex items-center justify-end gap-3 text-sm">
        <button
          type="button"
          className="btn-secondary"
          disabled={loading || page <= 1}
          onClick={() => setPage(page - 1)}
        >
          Trang trước
        </button>
        <span className="tabular-nums" aria-live="polite">
          Trang {page}
        </span>
        <button
          type="button"
          className="btn-secondary"
          disabled={loading || items.length < PAGE_SIZE}
          onClick={() => setPage(page + 1)}
        >
          Trang sau
        </button>
      </nav>
    </div>
  );
}

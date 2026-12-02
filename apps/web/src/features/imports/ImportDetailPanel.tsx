'use client';

import React from 'react';
import { RefreshCw } from 'lucide-react';
import {
  formatImportTime,
  getImportStatusDisplay,
  isPendingImportStatus,
  mapRequestErrorMessage,
  shortenHash,
  type ImportRequestError,
  type SafeImportDetail,
} from './import-state';
import { ErrorNotice, FOCUS_RING, StatusBadge } from './ImportFeedback';

export interface ImportDetailPanelProps {
  detail: SafeImportDetail | null;
  loading: boolean;
  refreshing: boolean;
  error: ImportRequestError | null;
  onRefresh: () => void;
  onSelectRevision: (id: string) => void;
}

export function ImportDetailPanel({
  detail,
  loading,
  refreshing,
  error,
  onRefresh,
  onSelectRevision,
}: ImportDetailPanelProps) {
  if (loading && !detail) {
    return (
      <section
        aria-busy="true"
        data-testid="import-detail-loading"
        className="space-y-3 border-b border-[var(--border-subtle)] pb-6"
      >
        <div className="h-5 w-48 animate-pulse rounded bg-[var(--bg-subtle)]" />
        <div className="h-16 w-full animate-pulse rounded bg-[var(--bg-subtle)]" />
      </section>
    );
  }

  if (error && !detail) {
    return (
      <section className="border-b border-[var(--border-subtle)] pb-6">
        <ErrorNotice
          testId="import-detail-error"
          message={mapRequestErrorMessage(error, 'detail')}
          correlationId={error.correlationId}
          onRetry={onRefresh}
        />
      </section>
    );
  }

  if (!detail) return null;

  const imp = detail.import;
  const pending = isPendingImportStatus(imp.status);

  return (
    <section
      aria-labelledby="import-detail-heading"
      data-testid="import-detail-panel"
      className="space-y-4 border-b border-[var(--border-subtle)] pb-6"
    >
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2
              id="import-detail-heading"
              className="text-base font-semibold text-[var(--text-primary)]"
            >
              Chi tiết lượt nhập: {imp.file_name}
            </h2>
            <StatusBadge display={getImportStatusDisplay(imp.status)} />
          </div>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-[var(--text-secondary)]">
            <span className="tabular-nums">Phiên bản #{imp.revision}</span>
            <span className="tabular-nums">Tạo lúc: {formatImportTime(imp.created_at)}</span>
            <span className="inline-flex items-center gap-1.5">
              <span>SHA-256:</span>
              <span
                data-testid="import-file-hash"
                className="tracking-badge text-xs"
                title={imp.file_hash}
                aria-label={`Mã băm SHA-256 đầy đủ: ${imp.file_hash}`}
              >
                {shortenHash(imp.file_hash)}
              </span>
            </span>
          </div>
        </div>

        <button
          type="button"
          data-testid="refresh-import-button"
          className={`btn-secondary ${FOCUS_RING}`}
          disabled={refreshing}
          onClick={onRefresh}
        >
          <RefreshCw aria-hidden="true" className={`h-4 w-4 ${refreshing ? 'animate-spin' : ''}`} />
          <span>{refreshing ? 'Đang làm mới…' : 'Làm mới'}</span>
        </button>
      </div>

      <div aria-live="polite" className="space-y-2">
        {error && (
          <ErrorNotice
            testId="import-detail-error"
            message={mapRequestErrorMessage(error, 'detail')}
            correlationId={error.correlationId}
            onRetry={onRefresh}
          />
        )}

        {pending && (
          <p
            role="status"
            data-testid="import-pending-notice"
            className="rounded-lg border border-[var(--status-warn-border)] bg-[var(--status-warn-bg)] px-4 py-3 text-sm text-[var(--status-warn-text)]"
          >
            Đang kiểm tra dữ liệu tệp chi nhánh. Nhấn &ldquo;Làm mới&rdquo; để cập nhật kết quả mới
            nhất.
          </p>
        )}

        {imp.status === 'BLOCKED' && (
          <p
            role="alert"
            data-testid="import-blocked-notice"
            className="rounded-lg border border-[var(--status-risk-border)] bg-[var(--status-risk-bg)] px-4 py-3 text-sm text-[var(--status-risk-text)]"
          >
            Các dòng dữ liệu có lỗi đang chặn việc áp dụng phiên bản này. Kiểm tra bảng kết quả từng
            dòng bên dưới, sửa tệp CSV rồi tải lên phiên bản mới.
          </p>
        )}

        <p
          data-testid="promotion-deferred-note"
          className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-4 py-2.5 text-sm text-[var(--text-secondary)]"
        >
          Tính năng áp dụng phiên bản nhập vào dữ liệu chi nhánh chính thức sẽ được bổ sung ở bản
          phát hành tiếp theo.
        </p>
      </div>

      <dl className="grid grid-cols-2 gap-3 border-y border-[var(--border-subtle)] py-4 sm:grid-cols-4">
        <div>
          <dt className="text-xs font-medium text-[var(--text-muted)]">Tổng số dòng</dt>
          <dd
            data-testid="count-total-rows"
            className="mt-1 text-lg font-semibold tabular-nums text-[var(--text-primary)]"
          >
            {imp.total_rows}
          </dd>
        </div>
        <div>
          <dt className="text-xs font-medium text-[var(--text-muted)]">Hợp lệ</dt>
          <dd
            data-testid="count-valid-rows"
            className="mt-1 text-lg font-semibold tabular-nums text-[var(--status-ok-text)]"
          >
            {imp.valid_rows}
          </dd>
        </div>
        <div>
          <dt className="text-xs font-medium text-[var(--text-muted)]">Lỗi</dt>
          <dd
            data-testid="count-error-rows"
            className="mt-1 text-lg font-semibold tabular-nums text-[var(--status-risk-text)]"
          >
            {imp.error_rows}
          </dd>
        </div>
        <div>
          <dt className="text-xs font-medium text-[var(--text-muted)]">Cảnh báo</dt>
          <dd
            data-testid="count-warning-rows"
            className="mt-1 text-lg font-semibold tabular-nums text-[var(--status-warn-text)]"
          >
            {imp.warning_rows}
          </dd>
        </div>
      </dl>

      <div className="space-y-2">
        <h3 className="text-sm font-semibold text-[var(--text-primary)]">
          Lịch sử phiên bản (<span className="tabular-nums">{detail.revisions.length}</span>)
        </h3>
        <div className="overflow-x-auto">
          <table className="modern-table">
            <thead>
              <tr>
                <th scope="col">Phiên bản</th>
                <th scope="col">Tên tệp</th>
                <th scope="col">Trạng thái</th>
                <th scope="col">Tổng / Hợp lệ / Lỗi / Cảnh báo</th>
                <th scope="col">Thời gian</th>
                <th scope="col">Thao tác</th>
              </tr>
            </thead>
            <tbody>
              {detail.revisions.map((rev) => {
                const isCurrent = rev.id === imp.id;
                return (
                  <tr key={rev.id}>
                    <td className="font-mono text-xs tabular-nums">#{rev.revision}</td>
                    <td className="font-medium">{rev.file_name}</td>
                    <td>
                      <StatusBadge display={getImportStatusDisplay(rev.status)} />
                    </td>
                    <td className="tabular-nums text-xs text-[var(--text-secondary)]">
                      {rev.total_rows} / {rev.valid_rows} / {rev.error_rows} / {rev.warning_rows}
                    </td>
                    <td className="tabular-nums text-xs text-[var(--text-secondary)]">
                      {formatImportTime(rev.created_at)}
                    </td>
                    <td>
                      <button
                        type="button"
                        data-testid={`open-revision-${rev.id}`}
                        className={`btn-secondary ${FOCUS_RING}`}
                        disabled={isCurrent}
                        onClick={() => onSelectRevision(rev.id)}
                      >
                        {isCurrent ? 'Đang xem' : 'Xem phiên bản'}
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    </section>
  );
}

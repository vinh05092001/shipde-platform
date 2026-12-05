'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  CheckCircle2,
  Download,
  Eye,
  FileImage,
  RefreshCw,
  Search,
  ShieldAlert,
  ShieldCheck,
  X,
} from 'lucide-react';
import { useAuth } from '@/context/AuthContext';
import {
  CorrelationId,
  ErrorPanel,
  ForbiddenPanel,
  LoadingPanel,
} from '@/components/notifications/StatePanels';
import { formatVietnamTime } from '@/features/tracking/timestamp';
import { loadUploadAccess, type UploadAccess } from './evidence-api';
import type { EvidenceProblem } from './evidence-command';
import type {
  EvidenceReadError,
  EvidenceReadFailure,
  ReturnEvidenceItem,
} from './evidence-read-api';
import {
  useReturnEvidenceRead,
  type EvidenceDetailState,
  type EvidenceDownloadState,
} from './useReturnEvidenceRead';

const ACCESS_TEXT =
  'Xem và tải bằng chứng hàng hoàn cần quyền nhận hàng hoàn hoặc cấu hình cửa hàng.';

const FILTER_PROBLEM_TEXT: Record<EvidenceProblem, string> = {
  ref_empty: 'Nhập mã vận đơn hoặc mã hồ sơ hàng hoàn.',
  ref_invalid: 'Mã hồ sơ hoặc vận đơn tối đa 255 ký tự và không chứa ký tự điều khiển.',
  file_missing: 'Chọn tệp bằng chứng.',
  not_png: 'Định dạng tệp không hợp lệ.',
  file_empty: 'Tệp rỗng (0 byte).',
  too_large: 'Tệp vượt giới hạn dung lượng.',
};

const LIST_ERROR_TEXT: Record<EvidenceReadFailure, string> = {
  unauthenticated: 'Phiên đăng nhập đã hết hạn.',
  forbidden: 'Bạn không có quyền xem danh sách bằng chứng hàng hoàn (403).',
  scope_forbidden: 'Tài khoản không thuộc phạm vi kho hoặc chi nhánh của bằng chứng này (403).',
  not_found: 'Không tìm thấy bằng chứng hàng hoàn phù hợp (404).',
  not_cleared: 'Bằng chứng chưa đạt kiểm tra an toàn (409).',
  rejected: 'Tham số tra cứu không hợp lệ. Kiểm tra mã vận đơn hoặc mã hồ sơ rồi thử lại.',
  integrity_failed: 'Dữ liệu bằng chứng không hợp lệ.',
  storage_unavailable: 'Kho lưu trữ bằng chứng tạm thời không phản hồi. Vui lòng thử lại sau.',
  unexpected_json: 'Phản hồi máy chủ không đúng định dạng danh sách bằng chứng.',
  unavailable: 'Không tải được danh sách bằng chứng hàng hoàn. Kiểm tra kết nối rồi thử lại.',
};

const DETAIL_ERROR_TEXT: Record<EvidenceReadFailure, string> = {
  unauthenticated: 'Phiên đăng nhập đã hết hạn.',
  forbidden: 'Bạn không có quyền xem chi tiết tệp bằng chứng này (403).',
  scope_forbidden: 'Tệp bằng chứng thuộc kho hoặc chi nhánh ngoài phạm vi của bạn (403).',
  not_found: 'Không tìm thấy tệp bằng chứng này hoặc tệp không còn hiệu lực (404).',
  not_cleared: 'Tệp bằng chứng chưa đạt kiểm tra an toàn (409).',
  rejected: 'Mã tệp bằng chứng không hợp lệ (400).',
  integrity_failed: 'Dữ liệu tệp bằng chứng không khớp kiểm tra toàn vẹn.',
  storage_unavailable: 'Kho lưu trữ tạm thời gián đoạn. Vui lòng thử lại sau.',
  unexpected_json: 'Phản hồi chi tiết tệp không đúng định dạng hợp lệ.',
  unavailable: 'Không đọc được thông tin chi tiết tệp. Kiểm tra kết nối rồi thử lại.',
};

const DOWNLOAD_ERROR_TEXT: Record<EvidenceReadFailure, string> = {
  unauthenticated: 'Phiên đăng nhập đã hết hạn. Không có tệp nào được tải xuống.',
  forbidden: 'Bạn không có quyền tải tệp bằng chứng này (403). Không có tệp nào được lưu.',
  scope_forbidden:
    'Tệp bằng chứng thuộc kho hoặc chi nhánh ngoài phạm vi của bạn (403). Không có tệp nào được lưu.',
  not_found:
    'Không tìm thấy tệp bằng chứng hoặc tệp không còn trong kho lưu trữ (404). Không có tệp nào được lưu.',
  not_cleared:
    'Tệp chưa đạt kiểm tra an toàn nên hệ thống chặn tải xuống (409). Không có tệp nào được lưu.',
  rejected: 'Mã tệp tải xuống không hợp lệ (400). Không có tệp nào được lưu.',
  integrity_failed:
    'Nội dung tệp bị thiếu hoặc không khớp mã kiểm tra SHA-256. Hệ thống đã hủy lưu tệp.',
  storage_unavailable:
    'Kho lưu trữ tạm thời không đọc được tệp (503). Chưa có tệp nào được lưu, vui lòng thử lại sau.',
  unexpected_json: 'Máy chủ trả về dữ liệu lỗi thay vì tệp nhị phân. Hệ thống đã chặn lưu tệp này.',
  unavailable: 'Không tải được tệp bằng chứng. Kiểm tra kết nối rồi thử lại.',
};

const MIME_LABEL: Record<string, string> = {
  'image/png': 'PNG',
  'image/jpeg': 'JPEG',
  'image/webp': 'WebP',
  'application/pdf': 'PDF',
  'text/csv': 'CSV',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'XLSX',
};

function formatFileSize(bytes: number): string {
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB (${bytes.toLocaleString('vi-VN')} byte)`;
  }
  if (bytes >= 1024) {
    return `${(bytes / 1024).toFixed(1)} KB (${bytes.toLocaleString('vi-VN')} byte)`;
  }
  return `${bytes.toLocaleString('vi-VN')} byte`;
}

function formatMime(mimeType: string): string {
  return MIME_LABEL[mimeType.toLowerCase()] ?? mimeType;
}

function formatExpiryDate(iso: string | null): string {
  if (!iso) return 'Không giới hạn';
  return formatVietnamTime(iso);
}

function ClearanceBadge({ item }: { item: ReturnEvidenceItem }) {
  if (item.clearance === 'cleared') {
    return (
      <span className="badge-ok">
        <ShieldCheck aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
        <span>Đạt kiểm tra</span>
      </span>
    );
  }
  return (
    <span className="badge-warn">
      <ShieldAlert aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
      <span>Chưa xác nhận an toàn</span>
    </span>
  );
}

function ReadAlert({
  error,
  copy,
  testId,
  onRetry,
  onDismiss,
}: {
  error: EvidenceReadError;
  copy: Record<EvidenceReadFailure, string>;
  testId: string;
  onRetry?: () => void;
  onDismiss?: () => void;
}) {
  return (
    <div
      role="alert"
      data-testid={testId}
      className="space-y-2 rounded-lg border border-(--status-risk-border) bg-(--status-risk-bg) p-3 text-(--status-risk-text)"
    >
      <p>{copy[error.kind]}</p>
      <CorrelationId value={error.correlationId} />
      {(onRetry || onDismiss) && (
        <div className="flex flex-wrap gap-2">
          {onRetry && (
            <button type="button" className="btn-secondary" onClick={onRetry}>
              Thử lại
            </button>
          )}
          {onDismiss && (
            <button type="button" className="btn-secondary" onClick={onDismiss}>
              Đóng thông báo
            </button>
          )}
        </div>
      )}
    </div>
  );
}

function DownloadFeedback({
  download,
  onDismiss,
}: {
  download: EvidenceDownloadState;
  onDismiss: () => void;
}) {
  if (download.done) {
    return (
      <div
        role="status"
        data-testid="evidence-download-done"
        className="space-y-2 rounded-lg border border-(--status-ok-border) bg-(--status-ok-bg) p-3 text-(--status-ok-text)"
      >
        <p className="flex items-start gap-2">
          <CheckCircle2 aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" />
          <span className="min-w-0 break-words">
            Đã tải xuống <strong className="break-all">{download.done.fileName}</strong> (
            <span className="tabular-nums">{formatFileSize(download.done.size)}</span>). Lượt tải đã
            được ghi nhận vào nhật ký truy cập.
          </span>
        </p>
        <CorrelationId value={download.done.correlationId} />
        <button type="button" className="btn-secondary" onClick={onDismiss}>
          Đã hiểu
        </button>
      </div>
    );
  }
  if (download.error) {
    return (
      <ReadAlert
        error={download.error.error}
        copy={DOWNLOAD_ERROR_TEXT}
        testId="evidence-download-error"
        onDismiss={onDismiss}
      />
    );
  }
  return null;
}

function DetailPanel({
  detail,
  downloadingId,
  onDownload,
  onRetry,
  onClose,
}: {
  detail: EvidenceDetailState;
  downloadingId: string | null;
  onDownload: (item: ReturnEvidenceItem) => void;
  onRetry: () => void;
  onClose: () => void;
}) {
  if (!detail.selectedId) return null;

  return (
    <section
      aria-label="Chi tiết bằng chứng hàng hoàn"
      data-testid="evidence-detail"
      className="space-y-3 rounded-lg border border-(--border-strong) bg-(--bg-subtle) p-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold text-(--text-primary)">Chi tiết tệp bằng chứng</h3>
        <button
          type="button"
          className="btn-secondary"
          data-testid="evidence-detail-close"
          onClick={onClose}
        >
          <X aria-hidden="true" className="h-4 w-4" />
          <span>Đóng chi tiết</span>
        </button>
      </div>

      {detail.loading && <LoadingPanel label="Đang đọc thông tin chi tiết bằng chứng" />}

      {!detail.loading && detail.error && (
        <ReadAlert
          error={detail.error}
          copy={DETAIL_ERROR_TEXT}
          testId="evidence-detail-error"
          onRetry={detail.error.kind === 'unavailable' ? onRetry : undefined}
        />
      )}

      {!detail.loading && detail.data && (
        <div className="space-y-3">
          <dl className="grid gap-3 sm:grid-cols-2">
            <div className="min-w-0 space-y-0.5">
              <dt className="text-xs font-semibold text-(--text-secondary)">Tên tệp</dt>
              <dd className="break-all font-medium text-(--text-primary)">
                {detail.data.item.fileName}
              </dd>
            </div>
            <div className="min-w-0 space-y-0.5">
              <dt className="text-xs font-semibold text-(--text-secondary)">Hồ sơ hàng hoàn</dt>
              <dd className="break-all font-mono text-(--text-primary)">
                {detail.data.item.entityId ?? '—'}
              </dd>
            </div>
            <div className="min-w-0 space-y-0.5">
              <dt className="text-xs font-semibold text-(--text-secondary)">
                Định dạng & dung lượng
              </dt>
              <dd className="tabular-nums text-(--text-primary)">
                {formatMime(detail.data.item.mimeType)} ·{' '}
                {formatFileSize(detail.data.item.fileSize)}
              </dd>
            </div>
            <div className="min-w-0 space-y-0.5">
              <dt className="text-xs font-semibold text-(--text-secondary)">
                Trạng thái kiểm tra an toàn
              </dt>
              <dd>
                <ClearanceBadge item={detail.data.item} />
              </dd>
            </div>
            <div className="min-w-0 space-y-0.5">
              <dt className="text-xs font-semibold text-(--text-secondary)">Tải lên lúc</dt>
              <dd className="tabular-nums text-(--text-primary)">
                {formatVietnamTime(detail.data.item.createdAt)}
              </dd>
            </div>
            <div className="min-w-0 space-y-0.5">
              <dt className="text-xs font-semibold text-(--text-secondary)">Lưu trữ & hết hạn</dt>
              <dd className="tabular-nums text-(--text-primary)">
                {detail.data.item.retentionDays ? `${detail.data.item.retentionDays} ngày · ` : ''}
                {formatExpiryDate(detail.data.item.expiresAt)}
              </dd>
            </div>
            <div className="min-w-0 space-y-0.5 sm:col-span-2">
              <dt className="text-xs font-semibold text-(--text-secondary)">Mã kiểm tra SHA-256</dt>
              <dd className="break-all font-mono text-xs text-(--text-primary)">
                {detail.data.item.checksum}
              </dd>
            </div>
            <div className="min-w-0 space-y-0.5 sm:col-span-2">
              <dt className="text-xs font-semibold text-(--text-secondary)">Mã tệp</dt>
              <dd className="break-all font-mono text-xs text-(--text-primary)">
                {detail.data.item.id}
              </dd>
            </div>
          </dl>

          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-(--border-subtle) pt-3">
            <CorrelationId value={detail.data.correlationId} />
            <button
              type="button"
              className="btn-primary"
              data-testid="evidence-detail-download"
              disabled={downloadingId !== null}
              aria-label={`Tải xuống ${detail.data.item.fileName}`}
              onClick={() => onDownload(detail.data!.item)}
            >
              <Download aria-hidden="true" className="h-4 w-4" />
              <span>{downloadingId === detail.data.item.id ? 'Đang tải xuống…' : 'Tải xuống'}</span>
            </button>
          </div>
        </div>
      )}
    </section>
  );
}

function ReadWorkspace({ token, onSignedOut }: { token: string; onSignedOut: () => void }) {
  const {
    filterInput,
    setFilterInput,
    appliedFilter,
    filterProblem,
    applyFilter,
    clearFilter,
    list,
    reload,
    goToPage,
    detail,
    inspect,
    closeDetail,
    download,
    startDownload,
    dismissDownload,
  } = useReturnEvidenceRead(token, onSignedOut);

  const totalPages = Math.max(1, Math.ceil(list.total / list.pageSize));
  const selectedItem = detail.selectedId
    ? (list.items.find((row) => row.id === detail.selectedId) ?? null)
    : null;

  const onFilterSubmit = (event: React.FormEvent) => {
    event.preventDefault();
    applyFilter();
  };

  return (
    <section data-testid="evidence-read-panel" className="modern-card space-y-4 p-4 text-sm">
      <div className="space-y-1">
        <h2 className="text-base font-semibold text-(--text-primary)">
          Danh sách bằng chứng hàng hoàn
        </h2>
        <p className="text-(--text-secondary)">
          Tra cứu các tệp bằng chứng hàng hoàn trong phạm vi kho và chi nhánh của phiên hiện tại.
          Mọi lượt tải xuống đều xác thực SHA-256 và ghi nhận nhật ký truy cập.
        </p>
      </div>

      <form
        onSubmit={onFilterSubmit}
        noValidate
        className="flex flex-col gap-3 sm:flex-row sm:items-end"
      >
        <label className="block min-w-0 flex-1 space-y-1">
          <span className="font-semibold text-(--text-primary)">
            Lọc theo mã vận đơn hoặc mã hồ sơ hàng hoàn
          </span>
          <input
            type="text"
            className="modern-input w-full font-mono"
            data-testid="evidence-filter-input"
            value={filterInput}
            onChange={(event) => setFilterInput(event.target.value)}
            placeholder="Để trống để xem toàn bộ bằng chứng hàng hoàn"
          />
        </label>
        <div className="flex flex-wrap gap-2">
          <button
            type="submit"
            className="btn-primary"
            data-testid="evidence-filter-submit"
            disabled={list.loading}
          >
            <Search aria-hidden="true" className="h-4 w-4" />
            <span>Tra cứu</span>
          </button>
          {(appliedFilter || filterInput) && (
            <button
              type="button"
              className="btn-secondary"
              data-testid="evidence-filter-clear"
              disabled={list.loading}
              onClick={clearFilter}
            >
              <span>Xóa lọc</span>
            </button>
          )}
          <button
            type="button"
            className="btn-secondary"
            data-testid="evidence-refresh"
            disabled={list.loading}
            onClick={reload}
          >
            <RefreshCw aria-hidden="true" className="h-4 w-4" />
            <span>Tải lại</span>
          </button>
        </div>
      </form>

      {filterProblem && (
        <p role="alert" data-testid="evidence-filter-error" className="text-(--status-risk-text)">
          {FILTER_PROBLEM_TEXT[filterProblem]}
        </p>
      )}

      <DownloadFeedback download={download} onDismiss={dismissDownload} />

      {list.loading && <LoadingPanel label="Đang tải danh sách bằng chứng hàng hoàn" />}

      {!list.loading &&
        list.error &&
        (list.error.kind === 'forbidden' || list.error.kind === 'scope_forbidden') && (
          <ForbiddenPanel
            message={LIST_ERROR_TEXT[list.error.kind]}
            correlationId={list.error.correlationId}
            links={[]}
            onRetry={reload}
          />
        )}

      {!list.loading &&
        list.error &&
        list.error.kind !== 'forbidden' &&
        list.error.kind !== 'scope_forbidden' && (
          <ErrorPanel
            title="Không tải được danh sách bằng chứng"
            error={{
              message: LIST_ERROR_TEXT[list.error.kind],
              correlationId: list.error.correlationId,
            }}
            onRetry={reload}
          />
        )}

      {!list.loading && !list.error && list.items.length === 0 && (
        <div
          data-testid="evidence-list-empty"
          className="space-y-3 rounded-lg border border-(--border-subtle) bg-(--bg-subtle) p-5 text-center"
        >
          <FileImage aria-hidden="true" className="mx-auto h-7 w-7 text-(--text-muted)" />
          <p className="font-semibold text-(--text-primary)">
            {appliedFilter
              ? 'Không có bằng chứng nào khớp mã hồ sơ đã nhập'
              : 'Chưa có bằng chứng hàng hoàn nào trong phạm vi của bạn'}
          </p>
          <p className="text-(--text-secondary)">
            {appliedFilter
              ? 'Kiểm tra lại mã vận đơn/UUID hoặc xóa bộ lọc để xem toàn bộ danh sách.'
              : 'Các ảnh bằng chứng hàng hoàn sau khi tải lên sẽ xuất hiện tại đây.'}
          </p>
          <div className="flex flex-wrap justify-center gap-2">
            {appliedFilter && (
              <button type="button" className="btn-secondary" onClick={clearFilter}>
                Xóa bộ lọc
              </button>
            )}
            <button type="button" className="btn-secondary" onClick={reload}>
              Tải lại danh sách
            </button>
          </div>
          <CorrelationId value={list.correlationId} />
        </div>
      )}

      {!list.loading && !list.error && list.items.length > 0 && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-(--text-secondary)">
            <p data-testid="evidence-list-summary" className="tabular-nums">
              Hiển thị {list.items.length} / {list.total} tệp · Trang {list.page} / {totalPages}
              {appliedFilter ? (
                <>
                  {' '}
                  · Hồ sơ <code className="font-mono break-all">{appliedFilter}</code>
                </>
              ) : null}
            </p>
            <CorrelationId value={list.correlationId} />
          </div>

          <div className="hidden overflow-x-auto md:block">
            <table className="modern-table" data-testid="evidence-table">
              <thead>
                <tr>
                  <th scope="col">Tên tệp</th>
                  <th scope="col">Hồ sơ hàng hoàn</th>
                  <th scope="col">Định dạng & dung lượng</th>
                  <th scope="col">An toàn</th>
                  <th scope="col">Ngày tải lên</th>
                  <th scope="col">Thao tác</th>
                </tr>
              </thead>
              <tbody>
                {list.items.map((item) => {
                  const isDownloading = download.downloadingId === item.id;
                  const isSelected = detail.selectedId === item.id;
                  return (
                    <tr key={item.id} data-testid={`evidence-row-${item.id}`}>
                      <td className="max-w-xs break-all font-medium">{item.fileName}</td>
                      <td className="break-all font-mono">{item.entityId ?? '—'}</td>
                      <td className="tabular-nums">
                        {formatMime(item.mimeType)} · {formatFileSize(item.fileSize)}
                      </td>
                      <td>
                        <ClearanceBadge item={item} />
                      </td>
                      <td className="tabular-nums whitespace-nowrap">
                        {formatVietnamTime(item.createdAt)}
                      </td>
                      <td>
                        <div className="flex flex-wrap gap-2">
                          <button
                            type="button"
                            className="btn-secondary"
                            aria-expanded={isSelected}
                            aria-label={`Xem chi tiết ${item.fileName}`}
                            onClick={() => inspect(item)}
                          >
                            <Eye aria-hidden="true" className="h-4 w-4" />
                            <span>Xem chi tiết</span>
                          </button>
                          <button
                            type="button"
                            className="btn-primary"
                            disabled={download.downloadingId !== null}
                            aria-label={`Tải xuống ${item.fileName}`}
                            onClick={() => startDownload(item)}
                          >
                            <Download aria-hidden="true" className="h-4 w-4" />
                            <span>{isDownloading ? 'Đang tải…' : 'Tải xuống'}</span>
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <ul className="space-y-3 md:hidden" data-testid="evidence-mobile-list">
            {list.items.map((item) => {
              const isDownloading = download.downloadingId === item.id;
              const isSelected = detail.selectedId === item.id;
              return (
                <li
                  key={item.id}
                  data-testid={`evidence-card-${item.id}`}
                  className="space-y-2 rounded-lg border border-(--border-subtle) p-3"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <p className="min-w-0 flex-1 break-all font-semibold text-(--text-primary)">
                      {item.fileName}
                    </p>
                    <ClearanceBadge item={item} />
                  </div>
                  <p className="break-all text-xs text-(--text-secondary)">
                    Hồ sơ: <code className="font-mono">{item.entityId ?? '—'}</code>
                  </p>
                  <p className="text-xs tabular-nums text-(--text-secondary)">
                    {formatMime(item.mimeType)} · {formatFileSize(item.fileSize)} ·{' '}
                    {formatVietnamTime(item.createdAt)}
                  </p>
                  <div className="flex flex-wrap gap-2 pt-1">
                    <button
                      type="button"
                      className="btn-secondary flex-1 justify-center"
                      aria-expanded={isSelected}
                      aria-label={`Xem chi tiết ${item.fileName}`}
                      onClick={() => inspect(item)}
                    >
                      <Eye aria-hidden="true" className="h-4 w-4" />
                      <span>Xem chi tiết</span>
                    </button>
                    <button
                      type="button"
                      className="btn-primary flex-1 justify-center"
                      disabled={download.downloadingId !== null}
                      aria-label={`Tải xuống ${item.fileName}`}
                      onClick={() => startDownload(item)}
                    >
                      <Download aria-hidden="true" className="h-4 w-4" />
                      <span>{isDownloading ? 'Đang tải…' : 'Tải xuống'}</span>
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>

          <nav
            aria-label="Phân trang bằng chứng hàng hoàn"
            data-testid="evidence-pagination"
            className="flex flex-wrap items-center justify-between gap-2 border-t border-(--border-subtle) pt-3"
          >
            <span className="text-xs tabular-nums text-(--text-secondary)">
              Trang {list.page} / {totalPages}
            </span>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                className="btn-secondary"
                data-testid="evidence-prev-page"
                disabled={list.page <= 1 || list.loading}
                onClick={() => goToPage(list.page - 1)}
              >
                Trang trước
              </button>
              <button
                type="button"
                className="btn-secondary"
                data-testid="evidence-next-page"
                disabled={list.page >= totalPages || list.loading}
                onClick={() => goToPage(list.page + 1)}
              >
                Trang sau
              </button>
            </div>
          </nav>

          <DetailPanel
            detail={detail}
            downloadingId={download.downloadingId}
            onDownload={startDownload}
            onRetry={() => {
              if (selectedItem) inspect(selectedItem);
            }}
            onClose={closeDetail}
          />
        </div>
      )}
    </section>
  );
}

/** SCR-RET-01 read half of FEAT-COM-06 (Slice B2a): browse, inspect metadata and download return evidence. */
export function ReturnEvidenceListPanel() {
  const { user, merchant, token, logout, isHydrating } = useAuth();
  const owner = user ? `${merchant?.id ?? user.merchant_id ?? ''}:${user.id}` : null;
  const signOut = useRef(logout);
  useEffect(() => {
    signOut.current = logout;
  });
  const onSignedOut = useCallback(() => signOut.current(), []);
  const [access, setAccess] = useState<{ token: string; value: UploadAccess } | null>(null);
  const [check, setCheck] = useState(0);

  useEffect(() => {
    if (!token) return;
    const abort = new AbortController();
    loadUploadAccess(token, abort.signal).then(
      (value) => {
        if (abort.signal.aborted) return;
        setAccess({ token, value });
        if (value === 'unauthenticated') signOut.current();
      },
      () => undefined
    );
    return () => abort.abort();
  }, [token, check]);

  if (isHydrating || !token || !owner) return null;
  const known = access?.token === token ? access.value : null;
  if (!known || known === 'unauthenticated') {
    return <LoadingPanel label="Đang kiểm tra quyền xem bằng chứng" />;
  }
  if (known === 'forbidden') {
    return (
      <ForbiddenPanel message={ACCESS_TEXT} links={[]} onRetry={() => setCheck((n) => n + 1)} />
    );
  }
  if (known === 'unavailable') {
    return (
      <ErrorPanel
        title="Không kiểm tra được quyền xem bằng chứng"
        error={{
          message: 'Kiểm tra kết nối rồi thử lại. Chưa có thay đổi nào.',
          correlationId: null,
        }}
        onRetry={() => setCheck((n) => n + 1)}
      />
    );
  }

  return <ReadWorkspace key={`${owner}:${token}`} token={token} onSignedOut={onSignedOut} />;
}

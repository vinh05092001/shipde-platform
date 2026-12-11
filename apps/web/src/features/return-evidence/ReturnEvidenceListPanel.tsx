'use client';

import { readBrowserSession } from '@/lib/session-transport';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  Ellipsis,
  Eye,
  FileImage,
  RefreshCw,
  Search,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  X,
} from 'lucide-react';
import { EmptyState } from '@/components/ui/EmptyState';
import { StatusBadge } from '@/components/ui/StatusBadge';
import { isUuid } from '@/features/cod-ledger/cod-ledger-api';
import { Sheet } from '@/components/ui/sheet';
import { useAuth } from '@/context/AuthContext';
import {
  CorrelationId,
  ErrorPanel,
  ForbiddenPanel,
  LoadingPanel,
} from '@/components/notifications/StatePanels';
import { formatVietnamTime } from '@/features/tracking/timestamp';
import { loadReturnEvidenceAccess, type ReturnEvidenceAccess } from './evidence-api';
import type { EvidenceProblem } from './evidence-command';
import type { BulkDeleteErrorCode, EvidenceDeleteFailure } from './evidence-delete-api';
import { EvidenceDeleteDialog } from './EvidenceDeleteDialog';
import type {
  EvidenceReadError,
  EvidenceReadFailure,
  ReturnEvidenceItem,
} from './evidence-read-api';
import {
  useReturnEvidenceRead,
  type EvidenceDeleteState,
  type EvidenceDetailState,
  type EvidenceDownloadState,
} from './useReturnEvidenceRead';

const ACCESS_TEXT =
  'Xem, tải và xóa bằng chứng hàng hoàn cần quyền nhận hàng hoàn hoặc cấu hình cửa hàng.';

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

const SINGLE_DELETE_ERROR_TEXT: Record<EvidenceDeleteFailure, string> = {
  unauthenticated: 'Phiên đăng nhập đã hết hạn. Không thể xác nhận xóa.',
  forbidden: 'Bạn không có quyền xóa bằng chứng hàng hoàn này (403). Tệp chưa bị xóa.',
  scope_forbidden:
    'Tệp bằng chứng hoặc hồ sơ hàng hoàn nằm ngoài phạm vi kho/chi nhánh của bạn (403). Tệp chưa bị xóa.',
  not_found:
    'Không tìm thấy tệp bằng chứng hoặc tệp đã được xóa trước đó (404). Danh sách đã được làm mới.',
  delete_pending:
    'Tệp này đang trong tiến trình xóa bởi yêu cầu khác hoặc lịch dọn dẹp (409). Danh sách đã được làm mới.',
  confirmation_required: 'Hệ thống yêu cầu xác nhận rõ ràng trước khi xóa tệp (400).',
  rejected: 'Yêu cầu xóa tệp không hợp lệ (400). Chưa có tệp nào bị xóa.',
  storage_unavailable:
    'Yêu cầu xóa đã được ghi nhận nhưng kho lưu trữ tạm thời gián đoạn (503). Hệ thống đã ẩn tệp chờ dọn dẹp tự động và đang làm mới danh sách.',
  unknown: 'Chưa xác định được kết quả xóa từ máy chủ.',
};

const BULK_DELETE_ERROR_TEXT: Record<EvidenceDeleteFailure, string> = {
  unauthenticated: 'Phiên đăng nhập đã hết hạn.',
  forbidden: 'Bạn không có quyền xóa hàng loạt bằng chứng hàng hoàn (403). Chưa có tệp nào bị xóa.',
  scope_forbidden: 'Tài khoản không thuộc phạm vi xóa các tệp đã chọn (403).',
  not_found: 'Không tìm thấy tệp bằng chứng cần xóa (404).',
  delete_pending: 'Các tệp đã chọn đang được xử lý xóa (409).',
  confirmation_required: 'Cần xác nhận rõ ràng trước khi xóa hàng loạt (400).',
  rejected:
    'Danh sách tệp gửi lên không hợp lệ hoặc vượt quá giới hạn (400). Chưa có tệp nào bị xóa.',
  storage_unavailable: 'Kho lưu trữ tạm thời gián đoạn (503).',
  unknown: 'Chưa xác định được kết quả xóa hàng loạt từ máy chủ.',
};

const BULK_ITEM_ERROR_TEXT: Record<BulkDeleteErrorCode, string> = {
  VALIDATION_ERROR: 'Mã tệp không hợp lệ.',
  ATTACHMENT_NOT_FOUND: 'Không tìm thấy tệp hoặc đã bị xóa trước đó.',
  SCOPE_FORBIDDEN: 'Ngoài phạm vi kho hoặc chi nhánh được cấp.',
  FORBIDDEN: 'Không có quyền xóa tệp bằng chứng này.',
  SESSION_INVALID: 'Phiên đăng nhập không còn hiệu lực.',
  ATTACHMENT_DELETE_PENDING: 'Tệp đang trong tiến trình xóa khác.',
  STORAGE_UNAVAILABLE: 'Kho lưu trữ tạm thời gián đoạn sau khi giữ chỗ xóa.',
  SERVICE_UNAVAILABLE: 'Dịch vụ kiểm tra quyền tạm thời gián đoạn, có thể thử lại sau.',
  INTERNAL_ERROR: 'Lỗi xử lý tạm thời từ máy chủ, vui lòng kiểm tra danh sách rồi thử lại.',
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
    return <StatusBadge tone="ok" icon={ShieldCheck} label="Đạt kiểm tra" />;
  }
  return (
    <StatusBadge
      tone="warn"
      icon={ShieldAlert}
      label={item.clearance === 'quarantined' ? 'Đã cách ly' : 'Chưa xác nhận an toàn'}
    />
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

function DeleteFeedback({
  deleteState,
  listLoading,
  feedbackRef,
  onReconcileRefresh,
  onDismiss,
}: {
  deleteState: EvidenceDeleteState;
  listLoading: boolean;
  feedbackRef: React.RefObject<HTMLDivElement | null>;
  onReconcileRefresh: () => void;
  onDismiss: () => void;
}) {
  if (deleteState.reconciliationRequired) {
    const lock = deleteState.reconciliationRequired;
    return (
      <div
        ref={feedbackRef}
        tabIndex={-1}
        role="alert"
        data-testid="evidence-delete-reconcile-banner"
        className="scroll-mt-20 space-y-2 rounded-lg border border-(--status-warn-border) bg-(--status-warn-bg) p-3 text-(--text-primary) focus:outline-2 focus:outline-(--border-focus)"
      >
        <p className="flex items-start gap-2 font-semibold text-(--status-warn-text)">
          <AlertTriangle aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" />
          <span>Chưa xác định được kết quả xóa từ máy chủ</span>
        </p>
        <p>
          Kết nối bị gián đoạn hoặc phản hồi không khớp hợp đồng sau khi gửi yêu cầu xóa{' '}
          <span className="font-semibold tabular-nums">{lock.count}</span> tệp. Hệ thống không tự
          động gửi lại yêu cầu xóa và tạm khóa thao tác xóa cho đến khi bạn tải lại danh sách để đối
          chiếu trạng thái thực tế.
        </p>
        <CorrelationId value={lock.correlationId} />
        <div>
          <button
            type="button"
            className="btn-primary"
            data-testid="evidence-reconcile-refresh"
            disabled={listLoading}
            onClick={onReconcileRefresh}
          >
            <RefreshCw aria-hidden="true" className="h-4 w-4" />
            <span>{listLoading ? 'Đang đối chiếu…' : 'Tải lại để đối chiếu'}</span>
          </button>
        </div>
      </div>
    );
  }

  const outcome = deleteState.outcome;
  if (!outcome) return null;

  if (outcome.kind === 'quarantine') {
    const kind = outcome.error?.kind;
    let message = 'Đã cách ly tệp. Hệ thống đã chặn tải xuống.';
    if (kind === 'forbidden' || kind === 'scope_forbidden') {
      message =
        'Bạn không có quyền cách ly tệp này (403). Kiểm tra quyền hoặc phạm vi kho, chi nhánh.';
    } else if (kind === 'not_found' || kind === 'rejected') {
      message = 'Yêu cầu cách ly bị từ chối. Kiểm tra lại tệp trong danh sách.';
    } else if (kind) {
      message =
        'Chưa xác định được kết quả cách ly. Kiểm tra trạng thái trong danh sách tải lại trước khi tiếp tục.';
    }
    return (
      <div
        ref={feedbackRef}
        tabIndex={-1}
        role={kind ? 'alert' : 'status'}
        className="scroll-mt-20 space-y-2 rounded-lg border border-(--border-subtle) bg-(--bg-subtle) p-3"
      >
        <p>
          {!kind && <strong className="break-all">{outcome.fileName} · </strong>}
          {message}
        </p>
        <CorrelationId value={outcome.correlationId} />
        <button type="button" className="btn-secondary" onClick={onDismiss}>
          Đóng thông báo
        </button>
      </div>
    );
  }

  if (outcome.kind === 'reconciled') {
    return (
      <div
        ref={feedbackRef}
        tabIndex={-1}
        role="status"
        data-testid="evidence-delete-reconciled"
        className="scroll-mt-20 space-y-2 rounded-lg border border-(--status-ok-border) bg-(--status-ok-bg) p-3 text-(--status-ok-text) focus:outline-2 focus:outline-(--border-focus)"
      >
        <p className="flex items-start gap-2">
          <CheckCircle2 aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" />
          <span>
            Đã đối chiếu lại danh sách bằng chứng mới nhất từ máy chủ. Kiểm tra các tệp còn tồn tại
            trước khi thực hiện thao tác xóa tiếp theo.
          </span>
        </p>
        <CorrelationId value={outcome.correlationId} />
        <button type="button" className="btn-secondary" onClick={onDismiss}>
          Đã hiểu
        </button>
      </div>
    );
  }

  if (outcome.kind === 'single_deleted') {
    return (
      <div
        ref={feedbackRef}
        tabIndex={-1}
        role="status"
        data-testid="evidence-delete-result"
        className="scroll-mt-20 space-y-2 rounded-lg border border-(--status-ok-border) bg-(--status-ok-bg) p-3 text-(--status-ok-text) focus:outline-2 focus:outline-(--border-focus)"
      >
        <p className="flex items-start gap-2">
          <CheckCircle2 aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" />
          <span className="min-w-0 break-words">
            Đã xóa <strong className="break-all">{outcome.fileName}</strong> khỏi kho lưu trữ và ghi
            nhận nhật ký xóa.
          </span>
        </p>
        <CorrelationId value={outcome.correlationId} />
        <button type="button" className="btn-secondary" onClick={onDismiss}>
          Đã hiểu
        </button>
      </div>
    );
  }

  if (outcome.kind === 'single_error') {
    return (
      <div
        ref={feedbackRef}
        tabIndex={-1}
        role="alert"
        data-testid="evidence-delete-result"
        className="scroll-mt-20 space-y-2 rounded-lg border border-(--status-risk-border) bg-(--status-risk-bg) p-3 text-(--status-risk-text) focus:outline-2 focus:outline-(--border-focus)"
      >
        <p className="min-w-0 break-words">
          Không xóa được <strong className="break-all">{outcome.fileName}</strong>:{' '}
          {SINGLE_DELETE_ERROR_TEXT[outcome.error.kind]}
        </p>
        <CorrelationId value={outcome.error.correlationId} />
        <button type="button" className="btn-secondary" onClick={onDismiss}>
          Đóng thông báo
        </button>
      </div>
    );
  }

  if (outcome.kind === 'bulk_error') {
    return (
      <div
        ref={feedbackRef}
        tabIndex={-1}
        role="alert"
        data-testid="evidence-delete-result"
        className="scroll-mt-20 space-y-2 rounded-lg border border-(--status-risk-border) bg-(--status-risk-bg) p-3 text-(--status-risk-text) focus:outline-2 focus:outline-(--border-focus)"
      >
        <p>
          Không thể xóa <span className="tabular-nums">{outcome.requestedCount}</span> tệp đã chọn:{' '}
          {BULK_DELETE_ERROR_TEXT[outcome.error.kind]}
        </p>
        <CorrelationId value={outcome.error.correlationId} />
        <button type="button" className="btn-secondary" onClick={onDismiss}>
          Đóng thông báo
        </button>
      </div>
    );
  }

  const allSucceeded = outcome.failedItems.length === 0;
  if (allSucceeded) {
    return (
      <div
        ref={feedbackRef}
        tabIndex={-1}
        role="status"
        data-testid="evidence-delete-result"
        className="scroll-mt-20 space-y-2 rounded-lg border border-(--status-ok-border) bg-(--status-ok-bg) p-3 text-(--status-ok-text) focus:outline-2 focus:outline-(--border-focus)"
      >
        <p className="flex items-start gap-2">
          <CheckCircle2 aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" />
          <span>
            Đã xóa <strong className="tabular-nums">{outcome.succeededCount}</strong> /{' '}
            <span className="tabular-nums">{outcome.totalRequested}</span> tệp bằng chứng đã chọn và
            ghi nhận nhật ký xóa.
          </span>
        </p>
        <CorrelationId value={outcome.correlationId} />
        <button type="button" className="btn-secondary" onClick={onDismiss}>
          Đã hiểu
        </button>
      </div>
    );
  }

  return (
    <div
      ref={feedbackRef}
      tabIndex={-1}
      role="alert"
      data-testid="evidence-delete-result"
      className="scroll-mt-20 space-y-2.5 rounded-lg border border-(--status-warn-border) bg-(--status-warn-bg) p-3 text-(--text-primary) focus:outline-2 focus:outline-(--border-focus)"
    >
      <p className="flex items-start gap-2 font-semibold text-(--status-warn-text)">
        <AlertTriangle aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" />
        <span>
          {outcome.succeededCount > 0
            ? `Đã xóa ${outcome.succeededCount} / ${outcome.totalRequested} tệp · ${outcome.failedItems.length} tệp thất bại`
            : `Không xóa được tệp nào (0 / ${outcome.totalRequested} tệp)`}
        </span>
      </p>
      <ul
        data-testid="evidence-delete-failed-list"
        className="space-y-1.5 rounded-md border border-(--border-subtle) bg-(--bg-card) p-2.5 text-xs"
      >
        {outcome.failedItems.map((failed) => (
          <li key={failed.id} className="space-y-0.5">
            <p className="break-all font-semibold text-(--text-primary)">{failed.fileName}</p>
            <p className="text-(--status-risk-text)">{BULK_ITEM_ERROR_TEXT[failed.errorCode]}</p>
          </li>
        ))}
      </ul>
      {outcome.retainedCount > 0 && (
        <p className="text-xs text-(--text-secondary)">
          Đã giữ lại lựa chọn cho{' '}
          <strong className="tabular-nums text-(--text-primary)">{outcome.retainedCount}</strong>{' '}
          tệp thất bại có thể thử lại trên trang hiện tại để bạn chủ động thao tác sau khi kiểm tra.
        </p>
      )}
      <CorrelationId value={outcome.correlationId} />
      <button type="button" className="btn-secondary" onClick={onDismiss}>
        Đóng thông báo
      </button>
    </div>
  );
}

function QuarantineButton({
  item,
  disabled,
  onClick,
}: {
  item: ReturnEvidenceItem;
  disabled: boolean;
  onClick: (item: ReturnEvidenceItem) => void;
}) {
  return (
    <button
      type="button"
      className="btn-secondary"
      disabled={disabled}
      aria-label={`Cách ly tệp ${item.fileName}`}
      onClick={() => onClick(item)}
    >
      <ShieldAlert aria-hidden="true" className="h-4 w-4 shrink-0" />
      <span>Cách ly tệp</span>
    </button>
  );
}

function DetailPanel({
  detail,
  downloadingId,
  deleteLocked,
  deleting,
  onDownload,
  onQuarantine,
  onDelete,
  onRetry,
  onClose,
}: {
  detail: EvidenceDetailState;
  downloadingId: string | null;
  deleteLocked: boolean;
  deleting: boolean;
  onDownload: (item: ReturnEvidenceItem) => void;
  onQuarantine?: (item: ReturnEvidenceItem) => void;
  onDelete: (item: ReturnEvidenceItem) => void;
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
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                className="btn-danger disabled:cursor-not-allowed disabled:opacity-50"
                data-testid="evidence-detail-delete"
                disabled={deleteLocked || deleting}
                aria-label={`Xóa tệp ${detail.data.item.fileName}`}
                onClick={() => onDelete(detail.data!.item)}
              >
                <Trash2 aria-hidden="true" className="h-4 w-4" />
                <span>Xóa</span>
              </button>
              {detail.data.item.clearance !== 'quarantined' && (
                <button
                  type="button"
                  className="btn-primary"
                  data-testid="evidence-detail-download"
                  disabled={downloadingId !== null || deleting}
                  aria-label={`Tải xuống ${detail.data.item.fileName}`}
                  onClick={() => onDownload(detail.data!.item)}
                >
                  <Download aria-hidden="true" className="h-4 w-4" />
                  <span>
                    {downloadingId === detail.data.item.id ? 'Đang tải xuống…' : 'Tải xuống'}
                  </span>
                </button>
              )}
              {onQuarantine && (
                <QuarantineButton
                  item={detail.data.item}
                  disabled={deleteLocked}
                  onClick={onQuarantine}
                />
              )}
            </div>
          </div>
        </div>
      )}
    </section>
  );
}

function ReadWorkspace({
  token,
  canQuarantine,
  compactActions,
  onSignedOut,
}: {
  token: string;
  canQuarantine: boolean;
  compactActions: boolean;
  onSignedOut: () => void;
}) {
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
    selectedIds,
    toggleSelectItem,
    toggleSelectAllOnPage,
    clearSelection,
    deleteState,
    requestSingleDelete,
    requestQuarantine,
    mayQuarantine,
    requestBulkDelete,
    cancelDeleteConfirmation,
    confirmDelete,
    dismissDeleteOutcome,
  } = useReturnEvidenceRead(token, onSignedOut, canQuarantine);

  const feedbackRef = useRef<HTMLDivElement | null>(null);
  // Event audit 08/12 (P2): a rejected filter is marked invalid and focused on every submit.
  const filterInputRef = useRef<HTMLInputElement | null>(null);
  const [filterSubmits, setFilterSubmits] = useState(0);
  useEffect(() => {
    if (filterSubmits > 0 && filterProblem) filterInputRef.current?.focus();
  }, [filterSubmits, filterProblem]);
  const desktopSelectAllRef = useRef<HTMLInputElement | null>(null);
  const mobileSelectAllRef = useRef<HTMLInputElement | null>(null);

  const totalPages = Math.max(1, Math.ceil(list.total / list.pageSize));
  const selectedSet = new Set(selectedIds);
  const allOnPageSelected = list.items.length > 0 && selectedIds.length === list.items.length;
  const someOnPageSelected = selectedIds.length > 0 && !allOnPageSelected;
  const needsReconciliation = deleteState.reconciliationRequired !== null;
  const deleteLocked = deleteState.deleting || list.loading || needsReconciliation;
  const selectedItem = detail.selectedId
    ? (list.items.find((row) => row.id === detail.selectedId) ?? null)
    : null;

  useEffect(() => {
    if (desktopSelectAllRef.current) desktopSelectAllRef.current.indeterminate = someOnPageSelected;
    if (mobileSelectAllRef.current) mobileSelectAllRef.current.indeterminate = someOnPageSelected;
  }, [someOnPageSelected]);

  // Restore keyboard focus deterministically to the delete outcome / reconciliation banner
  // after confirmation finishes (even when the deleted row has left the DOM).
  useEffect(() => {
    if (deleteState.feedbackFocusNonce === 0) return;
    const frame = window.requestAnimationFrame(() => {
      feedbackRef.current?.focus();
    });
    return () => window.cancelAnimationFrame(frame);
  }, [deleteState.feedbackFocusNonce]);

  const [actionsFor, setActionsFor] = useState<string | null>(null);
  function fileActions(item: ReturnEvidenceItem, mobile: boolean) {
    // Desktop and mobile rows coexist in the DOM. Only the selected trigger opens a dialog.
    const triggerId = (mobile ? 'mobile-' : 'desktop-') + item.id;
    function run(action: (item: ReturnEvidenceItem) => void) {
      setActionsFor(null);
      action(item);
    }
    const buttons = (
      <div className={mobile ? 'grid grid-cols-2 gap-2 pt-1' : 'flex flex-wrap gap-2'}>
        <button
          type="button"
          className="btn-secondary"
          aria-expanded={detail.selectedId === item.id}
          aria-label={`Xem chi tiết ${item.fileName}`}
          disabled={deleteState.deleting}
          onClick={() => run(inspect)}
        >
          <Eye aria-hidden="true" className="h-4 w-4" />
          <span>Xem chi tiết</span>
        </button>
        {item.clearance !== 'quarantined' && (
          <button
            type="button"
            className={compactActions ? 'btn-secondary' : 'btn-primary'}
            disabled={download.downloadingId !== null || deleteState.deleting}
            aria-label={`Tải xuống ${item.fileName}`}
            onClick={() => run(startDownload)}
          >
            <Download aria-hidden="true" className="h-4 w-4" />
            <span>{download.downloadingId === item.id ? 'Đang tải…' : 'Tải xuống'}</span>
          </button>
        )}
        {mayQuarantine(item) && (
          <QuarantineButton
            item={item}
            disabled={deleteLocked}
            onClick={() => run(requestQuarantine)}
          />
        )}
        <button
          type="button"
          className={
            mobile
              ? 'btn-danger col-span-2 justify-center whitespace-nowrap disabled:cursor-not-allowed disabled:opacity-50'
              : 'btn-danger disabled:cursor-not-allowed disabled:opacity-50'
          }
          data-testid={mobile ? `evidence-mobile-delete-${item.id}` : `evidence-delete-${item.id}`}
          disabled={deleteLocked}
          aria-label={`Xóa tệp ${item.fileName}`}
          onClick={() => run(requestSingleDelete)}
        >
          <Trash2 aria-hidden="true" className="h-4 w-4" />
          <span>Xóa</span>
        </button>
      </div>
    );
    if (!compactActions) return buttons;
    const label = 'Thao tác với ' + item.fileName;
    return (
      <>
        <button
          type="button"
          className="btn-secondary min-h-10 min-w-10"
          aria-label={label}
          title={label}
          aria-haspopup="dialog"
          onClick={() => setActionsFor(triggerId)}
        >
          <Ellipsis size={18} aria-hidden="true" />
        </button>
        {actionsFor === triggerId && (
          <Sheet
            open
            title="Thao tác với tệp"
            onOpenChange={(open) => {
              if (!open) setActionsFor(null);
            }}
          >
            <div className="space-y-3 p-4">
              <p className="truncate font-medium" title={item.fileName}>
                {item.fileName}
              </p>
              {buttons}
            </div>
          </Sheet>
        )}
      </>
    );
  }

  const onFilterSubmit = (event: React.FormEvent) => {
    event.preventDefault();
    if (deleteState.deleting) return;
    applyFilter();
    setFilterSubmits((n) => n + 1);
  };

  return (
    <section data-testid="evidence-read-panel" className="modern-card space-y-4 p-4 text-sm">
      <header>
        <h2
          className="text-base font-semibold text-(--text-primary)"
          title="Trong phạm vi kho và chi nhánh của bạn. Mọi lượt tải và xóa đều ghi nhật ký."
        >
          Bằng chứng đã lưu
        </h2>
        {compactActions && (
          <p className="text-meta text-(--text-secondary)">
            Ảnh và tài liệu của các kiện hoàn trong phạm vi kho của bạn.
          </p>
        )}
      </header>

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
            ref={filterInputRef}
            type="text"
            aria-invalid={filterProblem ? true : undefined}
            aria-describedby={filterProblem ? 'evidence-filter-error' : undefined}
            className="modern-input w-full font-mono"
            data-testid="evidence-filter-input"
            disabled={deleteState.deleting}
            value={filterInput}
            onChange={(event) => setFilterInput(event.target.value)}
            placeholder="Để trống để xem toàn bộ bằng chứng hàng hoàn"
          />
        </label>
        <div className="flex flex-wrap gap-2">
          <button
            type="submit"
            className={compactActions ? 'btn-secondary' : 'btn-primary'}
            data-testid="evidence-filter-submit"
            disabled={list.loading || deleteState.deleting}
          >
            <Search aria-hidden="true" className="h-4 w-4" />
            <span>Tra cứu</span>
          </button>
          {(appliedFilter || filterInput) && (
            <button
              type="button"
              className="btn-secondary"
              data-testid="evidence-filter-clear"
              disabled={list.loading || deleteState.deleting}
              onClick={clearFilter}
            >
              <span>Xóa lọc</span>
            </button>
          )}
          <button
            type="button"
            className="btn-secondary"
            data-testid="evidence-refresh"
            disabled={list.loading || deleteState.deleting}
            onClick={reload}
          >
            <RefreshCw aria-hidden="true" className="h-4 w-4" />
            <span>Tải lại</span>
          </button>
        </div>
      </form>

      {compactActions && appliedFilter && (
        <div className="flex min-w-0 items-center gap-2 text-sm">
          <span className="shrink-0 text-(--text-secondary)">Đang lọc</span>
          <span className="filter-chip min-w-0">
            <span className="truncate font-mono">
              {isUuid(appliedFilter) ? 'Hồ sơ đã chọn' : appliedFilter}
            </span>
            <button
              type="button"
              aria-label="Bỏ lọc hồ sơ"
              disabled={list.loading || deleteState.deleting}
              onClick={clearFilter}
            >
              <X size={14} aria-hidden="true" />
            </button>
          </span>
        </div>
      )}
      {filterProblem && (
        <p
          id="evidence-filter-error"
          role="alert"
          data-testid="evidence-filter-error"
          className="text-(--status-risk-text)"
        >
          {FILTER_PROBLEM_TEXT[filterProblem]}
        </p>
      )}

      <DeleteFeedback
        deleteState={deleteState}
        listLoading={list.loading}
        feedbackRef={feedbackRef}
        onReconcileRefresh={reload}
        onDismiss={dismissDeleteOutcome}
      />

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

      {!list.loading && !list.error && !compactActions && list.items.length === 0 && (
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
          <div className="flex flex-wrap justify-center gap-2">
            {appliedFilter ? (
              <button type="button" className="btn-secondary" onClick={clearFilter}>
                Xóa bộ lọc
              </button>
            ) : (
              <button type="button" className="btn-secondary" onClick={reload}>
                Tải lại danh sách
              </button>
            )}
          </div>
        </div>
      )}

      {!list.loading && !list.error && compactActions && list.items.length === 0 && (
        <EmptyState
          testId="evidence-list-empty"
          variant="plain"
          icon={FileImage}
          title={
            appliedFilter
              ? 'Không có bằng chứng nào khớp mã hồ sơ đã nhập'
              : 'Chưa có bằng chứng hàng hoàn nào trong phạm vi của bạn'
          }
          description={
            appliedFilter
              ? 'Xóa bộ lọc để xem các tệp khác trong kho.'
              : 'Ảnh và tài liệu đã lưu cho kiện hoàn sẽ xuất hiện ở đây.'
          }
          action={
            <button
              type="button"
              className="btn-secondary"
              onClick={appliedFilter ? clearFilter : reload}
            >
              {appliedFilter ? 'Xóa bộ lọc' : 'Tải lại danh sách'}
            </button>
          }
        />
      )}

      {!list.loading && !list.error && list.items.length > 0 && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-(--text-secondary)">
            <p data-testid="evidence-list-summary" className="tabular-nums">
              Hiển thị {list.items.length} / {list.total} tệp · Trang {list.page} / {totalPages}
              {appliedFilter && !compactActions ? (
                <>
                  {' '}
                  · Hồ sơ <code className="font-mono break-all">{appliedFilter}</code>
                </>
              ) : null}
            </p>
            <CorrelationId value={list.correlationId} />
          </div>

          {selectedIds.length > 0 && (
            <div
              data-testid="evidence-bulk-bar"
              role="region"
              aria-label="Thao tác hàng loạt cho bằng chứng đã chọn"
              className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-(--border-strong) bg-(--bg-subtle) px-3 py-2.5"
            >
              <p className="text-sm text-(--text-primary)">
                Đã chọn <strong className="tabular-nums">{selectedIds.length}</strong> tệp trên
                trang này
              </p>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  className="btn-secondary"
                  data-testid="evidence-clear-selection"
                  disabled={deleteState.deleting}
                  onClick={clearSelection}
                >
                  Bỏ chọn
                </button>
                <button
                  type="button"
                  className="btn-danger disabled:cursor-not-allowed disabled:opacity-50"
                  data-testid="evidence-bulk-delete"
                  disabled={deleteLocked}
                  onClick={requestBulkDelete}
                >
                  <Trash2 aria-hidden="true" className="h-4 w-4" />
                  <span>
                    Xóa đã chọn (<span className="tabular-nums">{selectedIds.length}</span>)
                  </span>
                </button>
              </div>
            </div>
          )}

          <div className="hidden overflow-x-auto md:block">
            <table className="modern-table" data-testid="evidence-table">
              <thead>
                <tr>
                  <th scope="col" className="w-11">
                    <label className="inline-flex min-h-10 min-w-10 cursor-pointer items-center justify-center">
                      <input
                        ref={desktopSelectAllRef}
                        type="checkbox"
                        className="h-4 w-4"
                        data-testid="evidence-select-all-desktop"
                        aria-label="Chọn tất cả tệp trên trang này"
                        checked={allOnPageSelected}
                        disabled={deleteLocked}
                        onChange={toggleSelectAllOnPage}
                      />
                    </label>
                  </th>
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
                  const isChecked = selectedSet.has(item.id);
                  return (
                    <tr key={item.id} data-testid={`evidence-row-${item.id}`}>
                      <td>
                        <label className="inline-flex min-h-10 min-w-10 cursor-pointer items-center justify-center">
                          <input
                            type="checkbox"
                            className="h-4 w-4"
                            data-testid={`evidence-select-${item.id}`}
                            aria-label={`Chọn tệp ${item.fileName}`}
                            checked={isChecked}
                            disabled={deleteLocked}
                            onChange={() => toggleSelectItem(item.id)}
                          />
                        </label>
                      </td>
                      <td className="max-w-xs font-medium">
                        <span title={item.fileName} className="line-clamp-2 wrap-anywhere">
                          {item.fileName}
                        </span>
                      </td>
                      <td className="max-w-44 font-mono">
                        <span
                          className="block truncate"
                          title={
                            compactActions && isUuid(item.entityId)
                              ? undefined
                              : (item.entityId ?? undefined)
                          }
                        >
                          {compactActions && isUuid(item.entityId)
                            ? 'Hồ sơ hàng hoàn'
                            : (item.entityId ?? '—')}
                        </span>
                      </td>
                      <td className="tabular-nums">
                        <span className="block truncate">{formatMime(item.mimeType)}</span>
                        <span
                          className="block truncate text-xs text-(--text-secondary)"
                          title={formatFileSize(item.fileSize)}
                        >
                          {formatFileSize(item.fileSize)}
                        </span>
                      </td>
                      <td>
                        <ClearanceBadge item={item} />
                      </td>
                      <td className="tabular-nums whitespace-nowrap">
                        {formatVietnamTime(item.createdAt)}
                      </td>
                      <td>{fileActions(item, false)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <div className="space-y-3 md:hidden">
            <label className="flex min-h-10 cursor-pointer items-center gap-2 rounded-lg border border-(--border-subtle) bg-(--bg-subtle) px-3 py-2 text-xs font-semibold text-(--text-primary)">
              <input
                ref={mobileSelectAllRef}
                type="checkbox"
                className="h-4 w-4 shrink-0"
                data-testid="evidence-select-all-mobile"
                checked={allOnPageSelected}
                disabled={deleteLocked}
                onChange={toggleSelectAllOnPage}
              />
              <span>
                Chọn tất cả trên trang này (
                <span className="tabular-nums">{list.items.length}</span>)
              </span>
            </label>

            <ul className="space-y-3" data-testid="evidence-mobile-list">
              {list.items.map((item) => {
                const isChecked = selectedSet.has(item.id);
                return (
                  <li
                    key={item.id}
                    data-testid={`evidence-card-${item.id}`}
                    className="space-y-2 rounded-lg border border-(--border-subtle) p-3"
                  >
                    <div className="flex items-start gap-2">
                      <label className="inline-flex min-h-10 min-w-10 shrink-0 cursor-pointer items-center justify-center">
                        <input
                          type="checkbox"
                          className="h-4 w-4"
                          data-testid={`evidence-mobile-select-${item.id}`}
                          aria-label={`Chọn tệp ${item.fileName}`}
                          checked={isChecked}
                          disabled={deleteLocked}
                          onChange={() => toggleSelectItem(item.id)}
                        />
                      </label>
                      <div className="min-w-0 flex-1 space-y-1.5">
                        <p className="break-all font-semibold text-(--text-primary)">
                          {item.fileName}
                        </p>
                        <div>
                          <ClearanceBadge item={item} />
                        </div>
                        <p className="break-all text-xs text-(--text-secondary)">
                          {compactActions && isUuid(item.entityId) ? (
                            'Hồ sơ hàng hoàn'
                          ) : (
                            <>
                              Hồ sơ: <code className="font-mono">{item.entityId ?? '—'}</code>
                            </>
                          )}
                        </p>
                        <p className="text-xs tabular-nums text-(--text-secondary)">
                          {formatMime(item.mimeType)} · {formatFileSize(item.fileSize)} ·{' '}
                          {formatVietnamTime(item.createdAt)}
                        </p>
                      </div>
                    </div>
                    {fileActions(item, true)}
                  </li>
                );
              })}
            </ul>
          </div>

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
                disabled={list.page <= 1 || list.loading || deleteState.deleting}
                onClick={() => goToPage(list.page - 1)}
              >
                Trang trước
              </button>
              <button
                type="button"
                className="btn-secondary"
                data-testid="evidence-next-page"
                disabled={list.page >= totalPages || list.loading || deleteState.deleting}
                onClick={() => goToPage(list.page + 1)}
              >
                Trang sau
              </button>
            </div>
          </nav>

          <DetailPanel
            detail={detail}
            downloadingId={download.downloadingId}
            deleteLocked={deleteLocked}
            deleting={deleteState.deleting}
            onDownload={startDownload}
            onQuarantine={
              detail.data && mayQuarantine(detail.data.item) ? requestQuarantine : undefined
            }
            onDelete={requestSingleDelete}
            onRetry={() => {
              if (selectedItem) inspect(selectedItem);
            }}
            onClose={closeDetail}
          />
        </div>
      )}

      {deleteState.confirming?.mode === 'quarantine' ? (
        <Sheet
          open
          variant="command"
          title="Cách ly tệp bằng chứng hàng hoàn"
          onOpenChange={(open) => {
            if (!open) cancelDeleteConfirmation();
          }}
        >
          <div className="space-y-4 p-4 text-sm text-(--text-primary)">
            <p className="break-all font-semibold">{deleteState.confirming.items[0].fileName}</p>
            <p>
              Hồ sơ hàng hoàn:{' '}
              <code className="break-all font-mono">
                {deleteState.confirming.items[0].entityId ?? '—'}
              </code>
            </p>
            <p>
              Tệp sẽ được giữ trong kho riêng tư. Sau khi cách ly, người dùng vẫn có thể xem thông
              tin tệp nhưng không thể tải xuống.
            </p>
            <div className="flex flex-wrap justify-end gap-2 border-t border-(--border-subtle) pt-3">
              <button
                type="button"
                className="btn-secondary"
                disabled={deleteState.deleting}
                onClick={cancelDeleteConfirmation}
              >
                Hủy
              </button>
              <button
                type="button"
                className="btn-danger"
                disabled={deleteState.deleting}
                onClick={confirmDelete}
              >
                {deleteState.deleting ? 'Đang cách ly…' : 'Xác nhận cách ly'}
              </button>
            </div>
          </div>
        </Sheet>
      ) : (
        deleteState.confirming && (
          <EvidenceDeleteDialog
            target={deleteState.confirming}
            deleting={deleteState.deleting}
            onConfirm={confirmDelete}
            onCancel={cancelDeleteConfirmation}
          />
        )
      )}
    </section>
  );
}

/** SCR-RET-01 read & confirmed-delete half of FEAT-COM-06 (Slices B2a + B2b). */
export function ReturnEvidenceListPanel({
  compactActions = false,
}: {
  compactActions?: boolean;
} = {}) {
  const { user, merchant, token, logout, isHydrating } = useAuth();
  const owner = user ? `${merchant?.id ?? user.merchant_id ?? ''}:${user.id}` : null;
  const signOut = useRef(logout);
  useEffect(() => {
    signOut.current = logout;
  });
  const onSignedOut = useCallback(() => signOut.current(), []);
  const [access, setAccess] = useState<{
    token: string;
    owner: string | null;
    value: ReturnEvidenceAccess;
  } | null>(null);
  const [check, setCheck] = useState(0);

  useEffect(() => {
    if (!token) return;
    const abort = new AbortController();
    loadReturnEvidenceAccess(token, abort.signal).then(
      (value) => {
        if (abort.signal.aborted || readBrowserSession() !== token) return;
        setAccess({ token, owner, value });
        if (value === 'unauthenticated') signOut.current();
      },
      () => undefined
    );
    return () => abort.abort();
  }, [token, owner, check]);

  if (isHydrating || !token || !owner) return null;
  const known = access?.token === token && access.owner === owner ? access.value : null;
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

  return (
    <ReadWorkspace
      key={`${owner}:${token}`}
      token={token}
      canQuarantine={known.canQuarantine}
      compactActions={compactActions}
      onSignedOut={onSignedOut}
    />
  );
}

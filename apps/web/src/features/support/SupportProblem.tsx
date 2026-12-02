import Link from 'next/link';
import React from 'react';
import type { SupportRequestError } from './support-api';

const CREATE: Record<SupportRequestError['kind'], string> = {
  unauthenticated: 'Phiên đăng nhập đã hết hạn. Đăng nhập lại để gửi yêu cầu hỗ trợ.',
  forbidden:
    'Bạn không có quyền tạo yêu cầu hỗ trợ (support:request_create). Liên hệ chủ shop để được cấp quyền.',
  not_found: 'Không thể gửi yêu cầu hỗ trợ. Vui lòng thử lại.',
  rejected:
    'Máy chủ chưa nhận nội dung này, chưa có yêu cầu nào được tạo. Kiểm tra tiêu đề và mô tả rồi gửi lại.',
  conflict:
    'Lần gửi trước dùng cùng mã gửi với nội dung khác, chưa có yêu cầu mới nào được tạo. Gửi lại để tạo yêu cầu với nội dung hiện tại.',
  unavailable:
    'Không thể gửi yêu cầu hỗ trợ. Vui lòng kiểm tra lại kết nối và thử lại. Yêu cầu có thể đã được ghi nhận, nên nội dung được giữ nguyên và "Thử lại" gửi đúng yêu cầu này, không tạo trùng.',
};

const READ: Record<SupportRequestError['kind'], string> = {
  unauthenticated: 'Phiên đăng nhập đã hết hạn. Đăng nhập lại để xem yêu cầu hỗ trợ.',
  forbidden: 'Bạn không có quyền truy cập vào yêu cầu hỗ trợ này.',
  not_found: 'Yêu cầu hỗ trợ không tồn tại hoặc đã bị xóa.',
  rejected: 'Yêu cầu hỗ trợ không tồn tại hoặc đã bị xóa.',
  conflict: 'Chưa tải được yêu cầu hỗ trợ. Thử lại sau ít phút.',
  unavailable: 'Chưa tải được yêu cầu hỗ trợ. Kiểm tra kết nối rồi thử lại.',
};

/**
 * Failures of a create or a read. Forbidden, not found and signed out are their own states with
 * their own next step; server text is never shown, only the lookup code.
 */
export function SupportProblem({
  error,
  action,
  uncertain = false,
  onRetry,
}: {
  error: SupportRequestError;
  /** A create that may already exist; a later 403 keeps saying so beside the lock. */
  uncertain?: boolean;
  action: 'create' | 'read';
  onRetry?: () => void;
}) {
  const kind = error.kind;
  const retryable = kind === 'unavailable' || (action === 'read' && kind === 'conflict');
  return (
    <div
      role="alert"
      data-testid={`support-${action}-${kind}`}
      className="max-w-3xl space-y-2 rounded-lg border border-[var(--status-risk-border)] bg-[var(--status-risk-bg)] p-3 text-sm text-[var(--status-risk-text)]"
    >
      <p>{(action === 'create' ? CREATE : READ)[kind]}</p>
      {uncertain && kind !== 'unavailable' && (
        <p data-testid="support-create-uncertain">
          Lần gửi trước chưa nhận được phản hồi nên yêu cầu có thể đã được ghi nhận. Nội dung được
          giữ nguyên để không tạo yêu cầu trùng.
        </p>
      )}
      <p className="text-xs text-[var(--text-secondary)]">
        Mã tra cứu: <span className="font-mono">{error.correlationId}</span>
      </p>
      <div className="flex flex-wrap gap-2">
        {retryable && onRetry && (
          <button type="button" className="btn-secondary" onClick={onRetry}>
            Thử lại
          </button>
        )}
        {kind === 'unauthenticated' && (
          <Link className="btn-secondary" href="/">
            Đăng nhập
          </Link>
        )}
        {action === 'read' &&
          (kind === 'not_found' || kind === 'rejected' || kind === 'forbidden') && (
            <Link className="btn-secondary" href="/support/new">
              Tạo yêu cầu hỗ trợ mới
            </Link>
          )}
      </div>
    </div>
  );
}

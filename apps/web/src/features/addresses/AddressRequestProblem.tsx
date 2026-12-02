import React from 'react';
import type { AddressRequestError } from './api';

/**
 * Request failures of the preview. Forbidden is its own state; every message says that the
 * typed address is kept and what to do next. Server messages are never shown.
 */
export function AddressRequestProblem({
  error,
  onRetry,
}: {
  error: AddressRequestError;
  onRetry: () => void;
}) {
  const forbidden = error.status === 403;
  const message = forbidden
    ? 'Bạn chưa có quyền order:view_create nên không thể chuẩn hóa địa chỉ. Liên hệ chủ shop để được cấp quyền. Địa chỉ đã nhập vẫn được giữ.'
    : error.status === 401
      ? 'Phiên đăng nhập đã hết hạn. Đăng nhập lại để kiểm tra địa chỉ; địa chỉ đã nhập vẫn được giữ.'
      : error.status === 400
        ? 'Địa chỉ chưa hợp lệ. Sửa các trường được đánh dấu rồi kiểm tra lại.'
        : 'Chưa kiểm tra được địa chỉ, không có dữ liệu nào bị thay đổi. Thử lại sau ít phút.';
  return (
    <div
      role="alert"
      data-testid={forbidden ? 'address-forbidden' : 'address-request-error'}
      className="space-y-2 rounded-lg border border-[var(--status-risk-border)] bg-[var(--status-risk-bg)] p-3 text-sm text-[var(--status-risk-text)]"
    >
      <p>{message}</p>
      {error.correlationId && (
        <p className="text-xs text-[var(--text-secondary)]">
          Mã tra cứu: <span className="font-mono">{error.correlationId}</span>
        </p>
      )}
      {!forbidden && error.status !== 400 && error.status !== 401 && (
        <button type="button" className="btn-secondary" onClick={onRetry}>
          Thử lại
        </button>
      )}
    </div>
  );
}

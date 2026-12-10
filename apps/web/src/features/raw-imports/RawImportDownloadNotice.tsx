'use client';

import React from 'react';
import { CorrelationId } from '@/components/notifications/StatePanels';
import type { DownloadStatus } from './useRawImportDownload';

/** FEAT-IMP-01 B2 download outcome (D23, D24): fixed text, the checksum or the correlation id. */
export function RawImportDownloadNotice({
  status,
  onRetry,
}: {
  status: DownloadStatus;
  onRetry: () => void;
}) {
  if (status.kind === 'running') {
    return (
      <p role="status" className="text-sm" data-testid="download-running">
        Đang tải xuống {status.record.file_name}…
      </p>
    );
  }
  if (status.kind === 'saved') {
    return (
      <div role="status" data-testid="download-saved" className="space-y-1 text-sm">
        <p className="font-semibold">
          Đã tải xuống {status.record.file_name}; dung lượng và mã SHA-256 khớp bản đã lưu.
        </p>
        <p>
          SHA-256: <code className="font-mono break-all">{status.record.sha256}</code>
        </p>
      </div>
    );
  }
  // 401 and 403 are shown by the page and the screen, not here.
  if (status.kind !== 'failed') return null;
  const { error, record } = status;
  if (error.kind.endsWith('session') || error.kind === 'forbidden') return null;
  // Retry only when nothing is known to be wrong with the file itself (D24).
  const retryable = error.kind === 'unavailable';
  const text = retryable
    ? 'Chưa đọc được tệp từ kho lưu trữ. Chưa lưu gì xuống máy; hãy thử lại.'
    : error.message;
  return (
    <div
      role="alert"
      data-testid="download-failed"
      className="space-y-2 rounded-lg border border-(--status-risk-border) bg-(--status-risk-bg) p-4 text-sm"
    >
      <p className="font-semibold">Không tải xuống được {record.file_name}</p>
      <p>{text}</p>
      <CorrelationId disclosure value={error.correlationId} />
      {retryable && (
        <button type="button" className="btn-secondary" onClick={onRetry}>
          Thử tải xuống lại
        </button>
      )}
    </div>
  );
}

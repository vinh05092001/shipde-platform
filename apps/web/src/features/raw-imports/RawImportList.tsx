'use client';

import React from 'react';
import { CorrelationId, ErrorPanel, LoadingPanel } from '@/components/notifications/StatePanels';
import {
  PAGE_SIZE,
  SOURCE_LABEL,
  SOURCE_TYPES,
  formatSize,
  formatTime,
  type SourceFilter,
} from './raw-imports-api';
import { RawImportDownloadNotice } from './RawImportDownloadNotice';
import type { useRawImportDownload } from './useRawImportDownload';
import type { useRawImportLineage } from './useRawImportLineage';
import type { useRawImportList } from './useRawImportList';

/**
 * FEAT-IMP-01 held raw file list (B1, D21), driven by {@link useRawImportList}, with the B2
 * per-row download action (D23) driven by {@link useRawImportDownload} and the B3 per-row revision
 * history (D26) driven by {@link useRawImportLineage}.
 */
export function RawImportList({
  list,
  downloads,
  history,
}: {
  list: ReturnType<typeof useRawImportList>;
  downloads: ReturnType<typeof useRawImportDownload>;
  history: Pick<ReturnType<typeof useRawImportLineage>, 'open' | 'busy'>;
}) {
  const { source, offset, setSource, nextPage, previousPage, retry, loading, page, error } = list;
  const pageNumber = offset / PAGE_SIZE + 1;
  const items = page?.items ?? [];

  let body: React.ReactNode;
  if (loading) body = <LoadingPanel label="Đang tải danh sách tệp gốc" />;
  else if (error?.kind === 'validation')
    body = (
      <div role="alert" data-testid="state-validation" className="modern-card space-y-3 p-6">
        <p className="font-semibold">Không áp dụng được bộ lọc</p>
        <CorrelationId value={error.correlationId} />
        <button type="button" className="btn-secondary" onClick={() => setSource('')}>
          Xoá bộ lọc và tải lại
        </button>
      </div>
    );
  else if (error)
    body = (
      <ErrorPanel
        title="Không tải được danh sách tệp gốc"
        error={{
          message: 'Danh sách chưa tải được. Dữ liệu không thay đổi.',
          correlationId: error.correlationId,
        }}
        onRetry={retry}
      />
    );
  else if (items.length === 0)
    body = (
      <div data-testid="state-empty" className="modern-card space-y-3 p-6 text-center">
        <p className="font-semibold">
          {offset > 0
            ? 'Trang này không còn tệp nào'
            : source
              ? `Chưa có tệp nào loại ${SOURCE_LABEL[source]}`
              : 'Chưa có tệp gốc nào'}
        </p>
        {source !== '' && offset === 0 && (
          <button type="button" className="btn-secondary" onClick={() => setSource('')}>
            Xoá bộ lọc
          </button>
        )}
      </div>
    );
  else
    body = (
      <div className="overflow-x-auto rounded-xl border border-(--border-subtle) bg-(--bg-card)">
        <table className="modern-table" data-testid="raw-import-table">
          <caption className="sr-only">Tệp gốc đã lưu, trang {pageNumber}</caption>
          <thead>
            <tr>
              <th scope="col">Tên tệp</th>
              <th scope="col">Loại nguồn</th>
              <th scope="col" className="text-right">
                Dung lượng
              </th>
              <th scope="col">SHA-256</th>
              <th scope="col">Tải lên lúc</th>
              <th scope="col">
                <span className="sr-only">Tác vụ</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {items.map((item) => (
              <tr key={item.id} data-testid={`raw-import-${item.id}`}>
                <td className="break-all">{item.file_name}</td>
                <td>{SOURCE_LABEL[item.source_type]}</td>
                <td className="text-right tabular-nums">{formatSize(item.size_bytes)}</td>
                <td>
                  <code className="font-mono text-xs break-all">{item.sha256}</code>
                </td>
                <td className="tabular-nums">{formatTime(item.created_at)}</td>
                <td className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    className="btn-secondary"
                    aria-label={`Lịch sử phiên bản ${item.file_name}`}
                    disabled={history.busy}
                    onClick={() => history.open(item)}
                  >
                    Phiên bản
                  </button>
                  <button
                    type="button"
                    className="btn-secondary"
                    aria-label={`Tải xuống ${item.file_name}`}
                    disabled={downloads.busy}
                    onClick={() => downloads.download(item)}
                  >
                    Tải xuống
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );

  return (
    <section aria-labelledby="raw-list-title" className="space-y-4">
      <h2 id="raw-list-title" className="font-semibold">
        Tệp gốc đã lưu
      </h2>
      <form
        className="flex flex-wrap items-end gap-3"
        aria-label="Lọc tệp gốc"
        onSubmit={(event) => event.preventDefault()}
      >
        <label className="flex flex-col gap-1 text-sm font-semibold">
          Lọc theo loại nguồn
          <select
            className="modern-input"
            value={source}
            onChange={(event) => setSource(event.target.value as SourceFilter)}
          >
            <option value="">Tất cả loại</option>
            {SOURCE_TYPES.map((type) => (
              <option key={type} value={type}>
                {SOURCE_LABEL[type]}
              </option>
            ))}
          </select>
        </label>
        {source !== '' && (
          <button type="button" className="btn-secondary" onClick={() => setSource('')}>
            Xóa bộ lọc
          </button>
        )}
      </form>
      <RawImportDownloadNotice
        status={downloads.status}
        onRetry={() => {
          if (downloads.status.kind === 'failed') downloads.download(downloads.status.record);
        }}
      />
      {body}
      <nav aria-label="Phân trang tệp gốc" className="flex items-center justify-end gap-3 text-sm">
        <button
          type="button"
          className="btn-secondary"
          disabled={loading || offset === 0}
          onClick={previousPage}
        >
          Trang trước
        </button>
        <span className="tabular-nums" aria-live="polite">
          Trang {pageNumber}
        </span>
        <button
          type="button"
          className="btn-secondary"
          disabled={loading || !page?.hasMore}
          onClick={nextPage}
        >
          Trang sau
        </button>
      </nav>
    </section>
  );
}

'use client';

import React from 'react';
import { Download, History } from 'lucide-react';
import { CorrelationId } from '@/components/notifications/StatePanels';
import { EmptyState } from '@/components/ui/EmptyState';
import { FilterBar } from '@/components/ui/FilterBar';
import { SectionCard } from '@/components/ui/SectionCard';
import { StatCard } from '@/components/ui/StatCard';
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
  if (loading)
    body = (
      <div role="status" className="space-y-3 p-3">
        <span className="sr-only">Đang tải danh sách tệp gốc</span>
        {[0, 1, 2].map((row) => (
          <div
            key={row}
            aria-hidden="true"
            className="h-16 animate-pulse rounded-lg bg-(--bg-subtle)"
          />
        ))}
      </div>
    );
  else if (error?.kind === 'validation')
    body = (
      <EmptyState
        kind="error"
        variant="plain"
        testId="state-validation"
        title="Không áp dụng được bộ lọc"
        action={
          <button type="button" className="btn-secondary" onClick={() => setSource('')}>
            Xoá bộ lọc và tải lại
          </button>
        }
      >
        <CorrelationId disclosure value={error.correlationId} />
      </EmptyState>
    );
  else if (error)
    body = (
      <EmptyState
        kind="error"
        variant="plain"
        testId="state-error"
        title="Không tải được danh sách tệp gốc"
        description="Danh sách chưa tải được. Dữ liệu không thay đổi."
        action={
          <button type="button" className="btn-secondary" onClick={retry}>
            Thử lại
          </button>
        }
      >
        <CorrelationId disclosure value={error.correlationId} />
      </EmptyState>
    );
  else if (items.length === 0)
    body = (
      <EmptyState
        kind={source ? 'filtered' : 'first-use'}
        variant="plain"
        testId="state-empty"
        title={
          offset > 0
            ? 'Trang này không còn tệp nào'
            : source
              ? `Chưa có tệp nào loại ${SOURCE_LABEL[source]}`
              : 'Chưa có tệp gốc nào'
        }
      />
    );
  else
    body = (
      <div className="min-w-0">
        <table
          role="table"
          className="block w-full table-fixed text-left text-sm lg:table"
          data-testid="raw-import-table"
        >
          <caption className="sr-only">Tệp gốc đã lưu, trang {pageNumber}</caption>
          <thead
            role="rowgroup"
            className="sr-only bg-(--bg-subtle) lg:not-sr-only lg:table-header-group"
          >
            <tr role="row">
              <th scope="col" role="columnheader" className="p-3">
                Tên tệp
              </th>
              <th scope="col" role="columnheader" className="p-3">
                Loại nguồn
              </th>
              <th scope="col" role="columnheader" className="p-3 text-right">
                Dung lượng
              </th>
              <th scope="col" role="columnheader" className="p-3">
                SHA-256
              </th>
              <th scope="col" role="columnheader" className="p-3">
                Tải lên lúc
              </th>
              <th scope="col" role="columnheader" className="p-3">
                <span className="sr-only">Tác vụ</span>
              </th>
            </tr>
          </thead>
          <tbody
            role="rowgroup"
            className="block divide-y divide-(--border-subtle) lg:table-row-group"
          >
            {items.map((item) => (
              <tr
                role="row"
                key={item.id}
                data-testid={`raw-import-${item.id}`}
                className="grid min-w-0 grid-cols-2 gap-3 p-3 lg:table-row"
              >
                <td role="cell" className="col-span-2 min-w-0 lg:p-3">
                  <span
                    aria-hidden="true"
                    className="block text-meta text-(--text-secondary) lg:hidden"
                  >
                    Tên tệp
                  </span>
                  <span className="block truncate font-medium" title={item.file_name}>
                    {item.file_name}
                  </span>
                </td>
                <td role="cell" className="min-w-0 lg:p-3">
                  <span
                    aria-hidden="true"
                    className="block text-meta text-(--text-secondary) lg:hidden"
                  >
                    Loại nguồn
                  </span>
                  <span className="block truncate" title={SOURCE_LABEL[item.source_type]}>
                    {SOURCE_LABEL[item.source_type]}
                  </span>
                </td>
                <td role="cell" className="min-w-0 text-right tabular-nums lg:p-3">
                  <span
                    aria-hidden="true"
                    className="block text-meta text-(--text-secondary) lg:hidden"
                  >
                    Dung lượng
                  </span>
                  <span className="block truncate">{formatSize(item.size_bytes)}</span>
                </td>
                <td role="cell" className="col-span-2 min-w-0 lg:p-3">
                  <span
                    aria-hidden="true"
                    className="block text-meta text-(--text-secondary) lg:hidden"
                  >
                    SHA-256
                  </span>
                  <code className="block truncate font-mono text-xs" title={item.sha256}>
                    {item.sha256}
                  </code>
                </td>
                <td role="cell" className="min-w-0 tabular-nums lg:p-3">
                  <span
                    aria-hidden="true"
                    className="block text-meta text-(--text-secondary) lg:hidden"
                  >
                    Tải lên lúc
                  </span>
                  <span className="block truncate" title={formatTime(item.created_at)}>
                    {formatTime(item.created_at)}
                  </span>
                </td>
                <td role="cell" className="min-w-0 lg:p-3">
                  <div className="flex flex-wrap justify-end gap-2">
                    <button
                      type="button"
                      className="btn-secondary"
                      aria-label={`Lịch sử phiên bản ${item.file_name}`}
                      title="Lịch sử phiên bản"
                      disabled={history.busy}
                      onClick={() => history.open(item)}
                    >
                      <History aria-hidden="true" size={16} />
                    </button>
                    <button
                      type="button"
                      className="btn-secondary"
                      aria-label={`Tải xuống ${item.file_name}`}
                      title="Tải xuống"
                      disabled={downloads.busy}
                      onClick={() => downloads.download(item)}
                    >
                      <Download aria-hidden="true" size={16} />
                    </button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );

  return (
    <div className="space-y-4">
      {page && !loading && !error && (
        <StatCard
          label="Tệp trên trang này"
          value={items.length}
          hint={`Trang ${pageNumber}`}
          tone={items.length ? 'info' : 'neutral'}
        />
      )}
      <SectionCard title="Tệp gốc đã lưu">
        <div className="space-y-4">
          <FilterBar
            label="Lọc tệp gốc"
            idPrefix="raw-import-source"
            fields={[
              {
                id: 'source',
                kind: 'select',
                label: 'Lọc theo loại nguồn',
                value: source,
                allLabel: 'Tất cả loại',
                options: SOURCE_TYPES.map((type) => ({ value: type, label: SOURCE_LABEL[type] })),
              },
            ]}
            onChange={(_id, value) => setSource(value as SourceFilter)}
            onClear={() => setSource('')}
            showClear={false}
            trailing={
              source ? (
                <button type="button" className="btn-secondary" onClick={() => setSource('')}>
                  Xóa bộ lọc
                </button>
              ) : undefined
            }
          />
          <RawImportDownloadNotice
            status={downloads.status}
            onRetry={() => {
              if (downloads.status.kind === 'failed') downloads.download(downloads.status.record);
            }}
          />
          {body}
          <nav
            aria-label="Phân trang tệp gốc"
            className="flex items-center justify-end gap-3 text-sm"
          >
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
        </div>
      </SectionCard>
    </div>
  );
}

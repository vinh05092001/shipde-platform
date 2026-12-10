'use client';

import React, { useEffect, useRef } from 'react';
import type { RawImport } from '@shipde/contracts';
import { CorrelationId } from '@/components/notifications/StatePanels';
import { SectionCard } from '@/components/ui/SectionCard';
import { StatusBadge } from '@/components/ui/StatusBadge';
import { formatTime } from './raw-imports-api';
import { RawImportReplaceForm, RawImportReplaceNotice } from './RawImportReplaceForm';
import type { useRawImportLineage } from './useRawImportLineage';

/**
 * FEAT-IMP-01 B3 revision history of one held file (D26), oldest first, with the replace form when
 * that file is current (D27). File names come from the loaded list page; unavailable names are labelled without showing IDs.
 */
export function RawImportLineagePanel({
  lineage,
  files,
}: {
  lineage: ReturnType<typeof useRawImportLineage>;
  files: readonly RawImport[];
}) {
  const { record, view, error, loading, command, busy } = lineage;
  const heading = useRef<HTMLHeadingElement>(null);
  const openedId = record?.id;
  useEffect(() => {
    if (openedId) heading.current?.focus();
  }, [openedId]);
  if (!record) return null;

  const names = new Map(files.map((f) => [f.id.toLowerCase(), f.file_name]));
  names.set(record.id.toLowerCase(), record.file_name);
  let body: React.ReactNode = null;
  if (loading)
    body = (
      <div role="status" className="space-y-3 p-3">
        <span className="sr-only">Đang tải lịch sử phiên bản</span>
        {[0, 1, 2].map((row) => (
          <div
            key={row}
            aria-hidden="true"
            className="h-16 animate-pulse rounded-lg bg-(--bg-subtle)"
          />
        ))}
      </div>
    );
  else if (error && !error.kind.endsWith('session') && error.kind !== 'forbidden')
    body = (
      <div role="alert" data-testid="lineage-error" className="space-y-2 text-sm">
        <p className="font-semibold">Không tải được lịch sử phiên bản</p>
        <p>
          {error.kind === 'not-found'
            ? error.message
            : 'Lịch sử chưa tải được. Dữ liệu không thay đổi.'}
        </p>
        <CorrelationId disclosure value={error.correlationId} />
        {error.kind !== 'not-found' && (
          <button type="button" className="btn-secondary" onClick={lineage.reload}>
            Tải lại lịch sử
          </button>
        )}
      </div>
    );
  else if (view) {
    const revisions = view.lineage.revisions;
    const last = revisions[revisions.length - 1];
    body = (
      <>
        <table
          role="table"
          className="block w-full table-fixed text-left text-sm lg:table"
          data-testid="lineage-table"
        >
          <caption className="sr-only">Các phiên bản, cũ nhất trước</caption>
          <thead
            role="rowgroup"
            className="sr-only bg-(--bg-subtle) lg:not-sr-only lg:table-header-group"
          >
            <tr role="row">
              <th scope="col" role="columnheader" className="p-3">
                Phiên bản
              </th>
              <th scope="col" role="columnheader" className="p-3">
                Tệp
              </th>
              <th scope="col" role="columnheader" className="p-3">
                Thay lúc
              </th>
              <th scope="col" role="columnheader" className="p-3">
                Trạng thái
              </th>
            </tr>
          </thead>
          <tbody
            role="rowgroup"
            className="block divide-y divide-(--border-subtle) lg:table-row-group"
          >
            {revisions.map((r) => {
              const name = names.get(r.raw_import_id.toLowerCase());
              const marks = [
                r === last ? 'Hiện hành' : 'Đã được thay',
                r.revision === view.revision ? 'Đang xem' : null,
              ].filter(Boolean);
              return (
                <tr
                  role="row"
                  key={r.raw_import_id}
                  data-testid={`revision-${r.revision}`}
                  className="grid min-w-0 grid-cols-2 gap-3 p-3 lg:table-row"
                >
                  <td role="cell" className="min-w-0 tabular-nums lg:p-3">
                    <span
                      aria-hidden="true"
                      className="block text-meta text-(--text-secondary) lg:hidden"
                    >
                      Phiên bản
                    </span>
                    {r.revision}
                  </td>
                  <td role="cell" className="min-w-0 lg:p-3">
                    <span
                      aria-hidden="true"
                      className="block text-meta text-(--text-secondary) lg:hidden"
                    >
                      Tệp
                    </span>
                    <span className="block truncate" title={name}>
                      {name ?? 'Không rõ tên tệp'}
                    </span>
                  </td>
                  <td role="cell" className="min-w-0 tabular-nums lg:p-3">
                    <span
                      aria-hidden="true"
                      className="block text-meta text-(--text-secondary) lg:hidden"
                    >
                      Thay lúc
                    </span>
                    <span
                      className="block truncate"
                      title={r.linked_at ? formatTime(r.linked_at) : undefined}
                    >
                      {r.linked_at ? formatTime(r.linked_at) : 'Bản gốc'}
                    </span>
                  </td>
                  <td role="cell" className="min-w-0 lg:p-3">
                    <StatusBadge
                      tone={r === last ? 'ok' : 'neutral'}
                      label={marks.join(' · ')}
                      className="max-w-full whitespace-normal clamp-2"
                    />
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {view.is_current ? (
          <RawImportReplaceForm
            key={`${view.raw_import_id}:${revisions.length}`}
            current={record}
            view={view}
            files={files}
            busy={busy}
            onReplace={lineage.supersede}
          />
        ) : (
          <p className="text-sm" data-testid="replace-not-current">
            Tệp này đã được thay; phiên bản hiện hành là {last.revision}. Chỉ phiên bản hiện hành
            mới thay được.
          </p>
        )}
      </>
    );
  }

  return (
    <SectionCard ariaLabel={`Lịch sử phiên bản: ${record.file_name}`} testId="lineage-panel">
      <div className="space-y-4">
        <div className="flex items-start justify-between gap-3">
          <h3
            id="lineage-title"
            ref={heading}
            tabIndex={-1}
            className="min-w-0 clamp-2 font-semibold"
            title={record.file_name}
          >
            Lịch sử phiên bản: {record.file_name}
          </h3>
          <button type="button" className="btn-secondary" disabled={busy} onClick={lineage.close}>
            Đóng
          </button>
        </div>
        <RawImportReplaceNotice status={command} onRetry={lineage.supersede} />
        {body}
      </div>
    </SectionCard>
  );
}

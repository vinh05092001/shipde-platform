'use client';

import React, { useEffect, useRef } from 'react';
import type { RawImport } from '@shipde/contracts';
import { CorrelationId, LoadingPanel } from '@/components/notifications/StatePanels';
import { formatTime } from './raw-imports-api';
import { RawImportReplaceForm, RawImportReplaceNotice } from './RawImportReplaceForm';
import type { useRawImportLineage } from './useRawImportLineage';

/**
 * FEAT-IMP-01 B3 revision history of one held file (D26), oldest first, with the replace form when
 * that file is current (D27). File names come from the loaded list page; others show their id.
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
  if (loading) body = <LoadingPanel label="Đang tải lịch sử phiên bản" />;
  else if (error && !error.kind.endsWith('session') && error.kind !== 'forbidden')
    body = (
      <div role="alert" data-testid="lineage-error" className="space-y-2 text-sm">
        <p className="font-semibold">Không tải được lịch sử phiên bản</p>
        <p>
          {error.kind === 'not-found'
            ? error.message
            : 'Lịch sử chưa tải được. Dữ liệu không thay đổi.'}
        </p>
        <CorrelationId value={error.correlationId} />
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
        <table className="modern-table" data-testid="lineage-table">
          <caption className="sr-only">Các phiên bản, cũ nhất trước</caption>
          <thead>
            <tr>
              <th scope="col">Phiên bản</th>
              <th scope="col">Tệp</th>
              <th scope="col">Thay lúc</th>
              <th scope="col">Trạng thái</th>
            </tr>
          </thead>
          <tbody>
            {revisions.map((r) => {
              const name = names.get(r.raw_import_id.toLowerCase());
              const marks = [
                r === last ? 'Hiện hành' : 'Đã được thay',
                r.revision === view.revision ? 'Đang xem' : null,
              ].filter(Boolean);
              return (
                <tr key={r.raw_import_id} data-testid={`revision-${r.revision}`}>
                  <td className="tabular-nums">{r.revision}</td>
                  <td className="break-all">
                    {name ?? <code className="font-mono text-xs">{r.raw_import_id}</code>}
                  </td>
                  <td className="tabular-nums">
                    {r.linked_at ? formatTime(r.linked_at) : 'Bản gốc'}
                  </td>
                  <td>{marks.join(' · ')}</td>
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
    <section
      aria-labelledby="lineage-title"
      data-testid="lineage-panel"
      className="modern-card space-y-4 p-6"
    >
      <div className="flex items-start justify-between gap-3">
        <h3 id="lineage-title" ref={heading} tabIndex={-1} className="font-semibold break-all">
          Lịch sử phiên bản: {record.file_name}
        </h3>
        <button type="button" className="btn-secondary" disabled={busy} onClick={lineage.close}>
          Đóng
        </button>
      </div>
      <RawImportReplaceNotice status={command} onRetry={lineage.supersede} />
      {body}
    </section>
  );
}

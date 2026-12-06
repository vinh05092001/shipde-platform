'use client';

import { useEffect, useRef, useState } from 'react';
import { Download } from 'lucide-react';
import { storedSessionToken } from '@/features/branch-activity/api';
import { downloadExport, isExportRequestError } from './api';
import { downloadProblem, exportFileName, saveExportFile } from './export-state';
import { type ExportHistoryItem, resourceLabels, statusLabels } from './export-history';

const displayTime = new Intl.DateTimeFormat('vi-VN', {
  dateStyle: 'medium',
  timeStyle: 'short',
  timeZone: 'Asia/Ho_Chi_Minh',
});
const displayCount = new Intl.NumberFormat('vi-VN');
const badgeStyles = {
  pending: 'bg-slate-100 text-slate-700',
  processing: 'bg-blue-50 text-blue-800',
  completed: 'bg-emerald-50 text-emerald-800',
  failed: 'bg-red-50 text-red-800',
};

function DownloadHistoryFile({ item, token }: { item: ExportHistoryItem; token: string }) {
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);
  const active = useRef<AbortController | null>(null);

  useEffect(() => () => active.current?.abort(), []);

  const download = async () => {
    if (active.current || storedSessionToken() !== token) return;
    const request = new AbortController();
    active.current = request;
    setBusy(true);
    setProblem('');
    const isCurrent = () => !request.signal.aborted && storedSessionToken() === token;
    try {
      const blob = await downloadExport(item.id, { signal: request.signal });
      if (!isCurrent()) return;
      saveExportFile(blob, exportFileName({ resource: item.resource, file_name: item.filename }));
    } catch (error) {
      if (!isCurrent()) return;
      setProblem(
        isExportRequestError(error)
          ? downloadProblem(error, item.resource === 'warehouses' ? 'warehouses' : 'users').message
          : 'Chưa tải được tệp. Thử lại sau ít phút.'
      );
    } finally {
      active.current = null;
      if (isCurrent()) setBusy(false);
    }
  };

  return (
    <>
      <button
        type="button"
        onClick={() => void download()}
        className="btn-secondary inline-flex items-center gap-1.5 whitespace-nowrap"
        aria-label={`Tải CSV · ${resourceLabels[item.resource]} · ${displayTime.format(new Date(item.createdAt))}`}
        disabled={busy}
      >
        <Download className="h-4 w-4" aria-hidden="true" />
        {busy ? 'Đang tải…' : 'Tải CSV'}
      </button>
      {problem && (
        <p role="alert" className="mt-1 max-w-48 text-xs text-red-800">
          {problem}
        </p>
      )}
    </>
  );
}

export function ExportHistoryTable({
  items,
  token,
}: {
  items: ExportHistoryItem[];
  token: string;
}) {
  return (
    <div
      className="overflow-x-auto rounded-lg border border-slate-200"
      role="region"
      aria-label="Bảng lịch sử xuất dữ liệu"
      tabIndex={0}
    >
      <table role="table" className="w-full text-left text-sm max-sm:block sm:min-w-xl">
        <thead role="rowgroup" className="sr-only bg-slate-50 text-slate-700 sm:not-sr-only">
          <tr role="row">
            <th role="columnheader" scope="col" className="px-4 py-3">
              Dữ liệu
            </th>
            <th role="columnheader" scope="col" className="px-4 py-3">
              Thời điểm tạo
            </th>
            <th role="columnheader" scope="col" className="px-4 py-3">
              Trạng thái
            </th>
            <th role="columnheader" scope="col" className="px-4 py-3">
              Số dòng đã xuất
            </th>
            <th role="columnheader" scope="col" className="px-4 py-3">
              Tệp
            </th>
          </tr>
        </thead>
        <tbody role="rowgroup" className="divide-y divide-slate-200 max-sm:block">
          {items.map((item) => (
            <tr
              key={item.id}
              role="row"
              className="max-sm:grid max-sm:grid-cols-2 max-sm:items-start max-sm:gap-x-2 max-sm:gap-y-2 max-sm:p-3"
            >
              <th role="rowheader" scope="row" className="font-medium sm:px-4 sm:py-3">
                {resourceLabels[item.resource]}
              </th>
              <td
                role="cell"
                className="whitespace-nowrap max-sm:col-span-2 max-sm:col-start-1 max-sm:row-start-2 max-sm:text-xs max-sm:text-slate-600 sm:px-4 sm:py-3"
              >
                <time dateTime={item.createdAt}>
                  {displayTime.format(new Date(item.createdAt))}
                </time>
              </td>
              <td
                role="cell"
                className="whitespace-nowrap max-sm:col-start-2 max-sm:row-start-1 max-sm:justify-self-end sm:px-4 sm:py-3"
              >
                <span
                  className={`rounded-full px-2 py-1 text-xs font-semibold ${badgeStyles[item.status]}`}
                >
                  {statusLabels[item.status]}
                </span>
              </td>
              <td role="cell" className="self-center sm:px-4 sm:py-3">
                {displayCount.format(item.succeeded)}
                <span className="sm:hidden" aria-hidden="true">
                  {' '}
                  dòng đã xuất
                </span>
                {item.failed > 0 && (
                  <span className="block text-xs text-red-800 max-sm:mt-0.5">
                    {displayCount.format(item.failed)} lỗi
                  </span>
                )}
              </td>
              <td role="cell" className="max-sm:justify-self-end sm:px-4 sm:py-3">
                {item.downloadable ? (
                  <DownloadHistoryFile item={item} token={token} />
                ) : (
                  <span className="hidden sm:inline">—</span>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

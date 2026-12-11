import React from 'react';
import type { CarrierStatementImportSummary } from '@shipde/contracts';
import { StatusBadge } from '@/components/ui/StatusBadge';
import { STATUS_TEXT } from './labels';
import { shortTime } from './read-labels';

/** The revision list of one account (D35): newest first, one row per import. */
export function ImportHistoryTable({
  items,
  onOpen,
}: {
  items: CarrierStatementImportSummary[];
  onOpen: (id: string) => void;
}) {
  return (
    <div className="min-w-0">
      <table className="block w-full text-sm lg:table">
        <caption className="sr-only">Các bản đã nhập (mới nhất trước)</caption>
        <thead className="sr-only bg-(--bg-subtle) text-left text-(--text-secondary) lg:not-sr-only lg:table-header-group">
          <tr>
            {[
              'Bản',
              'Tệp bảng kê',
              'Trạng thái',
              'Thời điểm',
              'Dòng / lỗi / cảnh báo',
              'Số lô',
              'Thao tác',
            ].map((title) => (
              <th key={title} scope="col" className="px-3 py-2 font-medium">
                {title}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="block divide-y divide-(--border-subtle) lg:table-row-group">
          {items.map((item) => (
            <tr
              key={item.id}
              data-testid="history-row"
              className="grid min-w-0 grid-cols-2 items-center gap-2 py-3 lg:table-row lg:[&>*]:px-3 lg:[&>*]:py-2"
            >
              <th scope="row" className="text-left tabular-nums">
                <span className="lg:sr-only">Bản </span>
                {item.revision}
              </th>
              <td className="col-span-2 min-w-0 break-all lg:max-w-xs">
                {item.file_name}{' '}
                <span className="block text-xs text-(--text-secondary)">
                  {item.file_size_bytes} byte
                </span>
              </td>
              <td className="col-start-2 row-start-1 justify-self-end">
                <StatusBadge
                  tone={item.status === 'BLOCKED' ? 'risk' : 'ok'}
                  label={STATUS_TEXT[item.status].label}
                />
              </td>
              <td className="col-span-2 tabular-nums">
                <time dateTime={item.created_at}>{shortTime(item.created_at)}</time>
              </td>
              <td className="tabular-nums">
                <span className="block text-xs text-(--text-secondary) lg:hidden">
                  Dòng / lỗi / cảnh báo
                </span>
                {item.line_count} / {item.error_line_count} / {item.warning_line_count}
              </td>
              <td className="tabular-nums">
                <span className="block text-xs text-(--text-secondary) lg:hidden">Số lô</span>
                {item.batches.length}
              </td>
              <td className="col-span-2 text-right">
                <button
                  type="button"
                  className="btn-secondary whitespace-nowrap"
                  onClick={() => onOpen(item.id)}
                >
                  Mở bản {item.revision}
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

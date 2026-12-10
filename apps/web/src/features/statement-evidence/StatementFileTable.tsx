import type { ReactNode } from 'react';
import { StatusBadge } from '@/components/ui/StatusBadge';
import type { ReturnEvidenceItem } from '../return-evidence/evidence-read-api';

export function StatementFileTable({
  items,
  downloadButton,
}: {
  items: ReturnEvidenceItem[];
  downloadButton: (item: ReturnEvidenceItem) => ReactNode;
}) {
  return (
    <table className="block w-full text-left text-sm sm:table" aria-label="Tệp của bảng kê">
      <thead className="sr-only bg-(--bg-subtle) text-(--text-secondary) sm:not-sr-only sm:table-header-group">
        <tr>
          {['Tên tệp', 'Dung lượng', 'Trạng thái tải', 'Thao tác'].map((label) => (
            <th key={label} scope="col" className="px-4 py-2 font-medium">
              {label}
            </th>
          ))}
        </tr>
      </thead>
      <tbody className="grid gap-3 p-3 sm:table-row-group sm:p-0">
        {items.map((item) => {
          const cleared = item.clearance === 'cleared';
          return (
            <tr
              key={item.id}
              className="grid gap-2 rounded-lg border border-(--border-subtle) p-3 max-sm:*:border-b-0! sm:table-row sm:rounded-none sm:border-x-0 sm:border-t-0"
            >
              <th scope="row" className="min-w-0 wrap-anywhere font-semibold sm:px-4 sm:py-3">
                {item.fileName}
              </th>
              <td className="whitespace-nowrap tabular-nums text-(--text-secondary) sm:px-4 sm:py-3">
                {item.fileSize.toLocaleString('vi-VN')} byte
              </td>
              <td className="sm:px-4 sm:py-3">
                <StatusBadge
                  tone={cleared ? 'ok' : 'warn'}
                  label={cleared ? 'Được phép tải' : 'Chưa được phép tải'}
                />
              </td>
              <td className="empty:hidden sm:px-4 sm:py-3 sm:empty:table-cell">
                {cleared && downloadButton(item)}
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

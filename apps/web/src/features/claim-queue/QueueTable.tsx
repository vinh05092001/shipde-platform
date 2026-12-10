import type { ClaimQueueItem } from '@shipde/contracts';
import { Eye } from 'lucide-react';
import Link from 'next/link';
import { useContext, useState } from 'react';
import { ShellPermissions } from '@/components/shell/AppShell';
import { Sheet } from '@/components/ui/sheet';
import { StatusBadge } from '@/components/ui/StatusBadge';
import { CATEGORY_LABEL, CARRIER_LABEL } from '../claim-policies/labels';
import { formatVnd } from '../claim-tracking/tracking-view';
import { formatVietnamTime } from '../exceptions/timestamp';
import { statuses } from './queue';

function ClaimType({ value }: { value: string }) {
  if (Object.hasOwn(CATEGORY_LABEL, value))
    return CATEGORY_LABEL[value as keyof typeof CATEGORY_LABEL];
  return <span className="font-mono text-xs text-(--text-muted)">{value}</span>;
}

const cell = 'min-w-0 @max-4xl:border-0! @4xl:table-cell @4xl:px-2 @4xl:py-3';
const moneyCell = cell + ' text-right tabular-nums whitespace-nowrap';
const mobileLabel = 'block text-xs text-(--text-secondary) @4xl:hidden';

export function QueueTable({ items }: { items: ClaimQueueItem[] }) {
  const [selected, select] = useState<ClaimQueueItem | null>(null);
  const permissions = useContext(ShellPermissions);
  return (
    <div className="@container">
      <table aria-label="Hồ sơ khiếu nại" className="block w-full text-left text-sm @4xl:table">
        <thead className="sr-only bg-(--bg-subtle) text-xs text-(--text-secondary) @4xl:not-sr-only @4xl:table-header-group">
          <tr>
            {[
              'Vận đơn / mã hãng',
              'Hãng / loại',
              'Hạn nộp',
              'Yêu cầu',
              'Hãng chấp nhận',
              'Trạng thái',
              'Hồ sơ',
            ].map((label, i) => (
              <th
                key={label}
                scope="col"
                className={i === 3 || i === 4 ? 'px-2 py-2 text-right' : 'px-2 py-2'}
              >
                {label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="block divide-y divide-(--border-card) @4xl:table-row-group">
          {items.map((row) => (
            <tr
              key={row.id}
              className="grid grid-cols-2 items-center gap-x-3 gap-y-2 p-4 @4xl:table-row"
            >
              <td className={cell}>
                <span
                  className="block max-w-40 truncate font-mono font-semibold"
                  title={row.tracking_code}
                >
                  {row.tracking_code}
                </span>
                {row.carrier_ticket && (
                  <span
                    className="block max-w-40 truncate font-mono text-xs text-(--text-secondary)"
                    title={row.carrier_ticket}
                  >
                    {row.carrier_ticket}
                  </span>
                )}
              </td>
              <td className={cell}>
                <span className="block whitespace-nowrap">{CARRIER_LABEL[row.carrier_code]}</span>
                <span className="block max-w-32 truncate text-xs text-(--text-secondary)">
                  <ClaimType value={row.claim_type} />
                </span>
              </td>
              <td className={cell}>
                <span className={mobileLabel}>Hạn nộp</span>
                <time className="whitespace-nowrap tabular-nums" dateTime={row.deadline_at}>
                  {formatVietnamTime(row.deadline_at).split(' ')[1]}
                </time>
              </td>
              <td className={moneyCell}>
                <span className={mobileLabel}>Yêu cầu</span>
                {formatVnd(row.requested_amount)}
              </td>
              <td className={moneyCell + ' col-start-2 row-start-3'}>
                <span className={mobileLabel}>Hãng chấp nhận</span>
                {formatVnd(row.accepted_amount)}
              </td>
              <td className={cell + ' col-start-1 row-start-3'}>
                <StatusBadge {...statuses[row.status]} />
              </td>
              <td className={cell + ' col-span-2 text-right'}>
                <button
                  type="button"
                  className="btn-secondary size-9 p-0"
                  title="Xem hồ sơ"
                  aria-label={'Xem hồ sơ ' + row.tracking_code}
                  onClick={() => select(row)}
                >
                  <Eye aria-hidden="true" size={16} />
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {selected && (
        <Sheet
          title="Hồ sơ khiếu nại"
          open
          onOpenChange={(open) => {
            if (!open) select(null);
          }}
        >
          <div className="space-y-4 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="break-all font-mono font-semibold">{selected.tracking_code}</span>
              <StatusBadge {...statuses[selected.status]} />
            </div>
            <dl className="grid grid-cols-2 gap-3 text-sm">
              {(
                [
                  ['Hãng vận chuyển', CARRIER_LABEL[selected.carrier_code]],
                  ['Loại khiếu nại', <ClaimType key="type" value={selected.claim_type} />],
                  [
                    'Mã khiếu nại của hãng',
                    <span key="ticket" className="font-mono">
                      {selected.carrier_ticket ?? 'Chưa có'}
                    </span>,
                  ],
                  ['Người phụ trách', selected.assignee_display_name ?? 'Chưa phân công'],
                  ['Số tiền yêu cầu', formatVnd(selected.requested_amount)],
                  ['Hãng chấp nhận', formatVnd(selected.accepted_amount)],
                  ['Hạn nộp', formatVietnamTime(selected.deadline_at)],
                  ['Chứng từ', selected.evidence_count],
                  ['Ngày tạo', formatVietnamTime(selected.created_at)],
                  ['Cập nhật', formatVietnamTime(selected.updated_at)],
                ] as const
              ).map(([label, value]) => (
                <div key={label}>
                  <dt className="text-xs text-(--text-secondary)">{label}</dt>
                  <dd className="break-words tabular-nums">{value}</dd>
                </div>
              ))}
            </dl>
            {permissions?.includes('claim:verify_submit') && (
              <Link href={'/claims/cases/' + selected.id} className="btn-secondary">
                Mở chi tiết khiếu nại
              </Link>
            )}
          </div>
        </Sheet>
      )}
    </div>
  );
}

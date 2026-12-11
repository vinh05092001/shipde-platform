import type { ClaimQueueItem } from '@shipde/contracts';
import { ChevronRight, Paperclip } from 'lucide-react';
import Link from 'next/link';
import { useContext, useState } from 'react';
import { ShellPermissions } from '@/components/shell/AppShell';
import { Sheet } from '@/components/ui/sheet';
import { StatusBadge } from '@/components/ui/StatusBadge';
import { CATEGORY_LABEL, CARRIER_LABEL } from '../claim-policies/labels';
import { formatVnd } from '../claim-tracking/tracking-view';
import { formatVietnamTime } from '../exceptions/timestamp';
import { statuses } from './queue';

function claimType(value: string) {
  return Object.hasOwn(CATEGORY_LABEL, value)
    ? CATEGORY_LABEL[value as keyof typeof CATEGORY_LABEL]
    : 'Chưa phân loại';
}

const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const publicCode = (value: string | null) => (value && !UUID.test(value) ? value : null);
const cell = 'min-w-0 @max-4xl:border-0! @4xl:table-cell @4xl:px-2 @4xl:py-3';
const moneyCell = cell + ' text-right tabular-nums';
const mobileLabel = 'block text-xs text-(--text-secondary) @4xl:hidden';
const quiet = 'text-xs text-(--text-secondary)';

const columns = [
  { label: 'Vận đơn / Hãng', width: '@4xl:w-1/6' },
  { label: 'Loại', width: '@4xl:w-1/9' },
  { label: 'Trạng thái', width: '@4xl:w-1/7' },
  { label: 'Hạn khiếu nại', width: '@4xl:w-1/8' },
  { label: 'Yêu cầu', right: true, width: '@4xl:w-1/9' },
  { label: 'Hãng chấp nhận', right: true, width: '@4xl:w-1/9' },
  { label: 'Phụ trách', width: '@4xl:w-1/8' },
  { label: 'Bằng chứng', width: '@4xl:w-1/12' },
  { label: 'Xem', screenReaderOnly: true, width: '@4xl:w-12' },
];

function VisibleText({ value, className = '' }: { value: string; className?: string }) {
  return (
    <span className={`block truncate ${className}`} title={value}>
      {value}
    </span>
  );
}

function urgency(row: ClaimQueueItem, now: number) {
  if (row.deadline_at === null) return null;
  if (row.status !== 'DRAFT' && row.status !== 'SUBMITTED' && row.status !== 'IN_REVIEW')
    return null;
  const remaining = Date.parse(row.deadline_at.toUpperCase().replace(/(\.\d{1,3})\d*/, '$1')) - now;
  if (remaining < 0) return { label: 'Quá hạn', tone: 'risk' } as const;
  if (remaining <= 86_400_000) return { label: 'Sắp đến hạn', tone: 'warn' } as const;
  return null;
}

export function QueueTable({ items }: { items: ClaimQueueItem[] }) {
  const [selected, select] = useState<ClaimQueueItem | null>(null);
  const [now] = useState(() => Date.now());
  const permissions = useContext(ShellPermissions);
  return (
    <div className="@container">
      <table
        aria-label="Hồ sơ khiếu nại"
        className="block w-full text-left text-sm @4xl:table @4xl:table-fixed"
      >
        <caption className="sr-only">Các hồ sơ theo thứ tự đã chọn</caption>
        <thead className="sr-only bg-(--bg-subtle) text-xs text-(--text-secondary) @4xl:not-sr-only @4xl:table-header-group">
          <tr>
            {columns.map(({ label, right, screenReaderOnly, width }) => (
              <th
                key={label}
                scope="col"
                className={`px-2 py-2 ${width} ${right ? 'text-right' : ''}`}
              >
                <span className={screenReaderOnly ? 'sr-only' : 'block truncate'} title={label}>
                  {label}
                </span>
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="block divide-y divide-(--border-card) @4xl:table-row-group">
          {items.map((row) => {
            const tracking = publicCode(row.tracking_code) ?? 'Vận đơn';
            const deadline = row.deadline_at ? formatVietnamTime(row.deadline_at) : null;
            const [time, date] = (deadline ?? '').split(' ');
            const due = urgency(row, now);
            return (
              <tr
                key={row.id}
                className="grid grid-cols-2 items-start gap-x-3 gap-y-2 p-4 hover:bg-(--bg-subtle) @4xl:table-row @4xl:align-top"
              >
                <th scope="row" className={cell + ' text-left'}>
                  <VisibleText value={tracking} className="font-semibold" />
                  <VisibleText
                    value={CARRIER_LABEL[row.carrier_code]}
                    className={quiet + ' font-normal'}
                  />
                </th>
                <td className={cell + ' col-start-1 row-start-2'}>
                  <span className={mobileLabel}>Loại</span>
                  <VisibleText value={claimType(row.claim_type)} />
                </td>
                <td className={cell + ' col-start-2 row-start-1'}>
                  <StatusBadge
                    {...statuses[row.status]}
                    title={statuses[row.status].label}
                    className="max-w-full overflow-hidden whitespace-nowrap"
                  />
                </td>
                <td className={cell + ' col-start-2 row-start-2'}>
                  <span className={mobileLabel}>Hạn khiếu nại</span>
                  {row.deadline_at && deadline ? (
                    <time
                      dateTime={row.deadline_at}
                      title={deadline}
                      className="block truncate tabular-nums"
                    >
                      <span>{date}</span> <span className={quiet}>{time}</span>
                    </time>
                  ) : (
                    <VisibleText value="Chưa xác định" className={quiet} />
                  )}
                  {due && (
                    <VisibleText
                      value={due.label}
                      className={
                        due.tone === 'risk'
                          ? 'text-xs font-semibold text-(--status-risk-text)'
                          : 'text-xs font-semibold text-(--status-warn-text)'
                      }
                    />
                  )}
                </td>
                <td className={moneyCell}>
                  <span className={mobileLabel}>Yêu cầu</span>
                  <VisibleText value={formatVnd(row.requested_amount)} />
                </td>
                <td className={moneyCell}>
                  <span className={mobileLabel}>Hãng chấp nhận</span>
                  <VisibleText value={formatVnd(row.accepted_amount)} />
                </td>
                <td className={cell}>
                  <span className={mobileLabel}>Phụ trách</span>
                  <VisibleText value={publicCode(row.assignee_display_name) ?? 'Chưa phân công'} />
                </td>
                <td className={cell}>
                  <span className={mobileLabel}>Bằng chứng</span>
                  <span className="flex items-center gap-1 whitespace-nowrap tabular-nums">
                    <Paperclip aria-hidden="true" size={14} /> {row.evidence_count} tệp
                  </span>
                </td>
                <td className={cell + ' col-span-2 text-right'}>
                  <button
                    type="button"
                    className="btn-secondary size-9 p-0"
                    title="Xem hồ sơ"
                    aria-label={'Xem hồ sơ ' + tracking}
                    onClick={() => select(row)}
                  >
                    <ChevronRight aria-hidden="true" size={16} />
                  </button>
                </td>
              </tr>
            );
          })}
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
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="min-w-0">
                <h3
                  className="clamp-2 font-semibold"
                  title={publicCode(selected.tracking_code) ?? undefined}
                >
                  {publicCode(selected.tracking_code) ?? 'Vận đơn'}
                </h3>
                <VisibleText
                  value={
                    CARRIER_LABEL[selected.carrier_code] + ' · ' + claimType(selected.claim_type)
                  }
                  className={quiet}
                />
              </div>
              <StatusBadge {...statuses[selected.status]} />
            </div>
            <dl className="grid grid-cols-2 gap-2">
              <div className="min-w-0 rounded-lg bg-(--bg-subtle) p-3">
                <dt className={quiet}>Số tiền yêu cầu</dt>
                <dd className="font-semibold tabular-nums">
                  <VisibleText value={formatVnd(selected.requested_amount)} />
                </dd>
              </div>
              <div className="min-w-0 rounded-lg bg-(--status-ok-bg) p-3">
                <dt className={quiet}>Hãng chấp nhận</dt>
                <dd className="font-semibold tabular-nums">
                  <VisibleText value={formatVnd(selected.accepted_amount)} />
                </dd>
              </div>
            </dl>
            <dl className="grid grid-cols-2 gap-3 text-sm">
              {[
                [
                  'Mã khiếu nại của hãng',
                  publicCode(selected.carrier_ticket) ??
                    (selected.carrier_ticket ? 'Xem chi tiết kỹ thuật' : 'Chưa có'),
                ],
                ['Người phụ trách', publicCode(selected.assignee_display_name) ?? 'Chưa phân công'],
                [
                  'Hạn khiếu nại',
                  selected.deadline_at ? formatVietnamTime(selected.deadline_at) : 'Chưa xác định',
                ],
                ['Bằng chứng', `${selected.evidence_count} tệp`],
                ['Ngày tạo', formatVietnamTime(selected.created_at)],
                ['Cập nhật', formatVietnamTime(selected.updated_at)],
              ].map(([label, value]) => (
                <div key={label} className="min-w-0">
                  <dt className={quiet}>{label}</dt>
                  <dd className="clamp-2 tabular-nums" title={value}>
                    {value}
                  </dd>
                </div>
              ))}
            </dl>
            {(!publicCode(selected.tracking_code) ||
              (selected.carrier_ticket && !publicCode(selected.carrier_ticket))) && (
              <details className={quiet}>
                <summary className="cursor-pointer">Chi tiết kỹ thuật</summary>
                <dl className="mt-2 space-y-2">
                  {!publicCode(selected.tracking_code) && (
                    <div>
                      <dt>Mã vận đơn</dt>
                      <dd className="break-all font-mono">{selected.tracking_code}</dd>
                    </div>
                  )}
                  {selected.carrier_ticket && !publicCode(selected.carrier_ticket) && (
                    <div>
                      <dt>Mã khiếu nại của hãng</dt>
                      <dd className="break-all font-mono">{selected.carrier_ticket}</dd>
                    </div>
                  )}
                </dl>
              </details>
            )}
            <p
              role="note"
              className="rounded-lg border border-(--status-info-border) bg-(--status-info-bg) p-3 text-sm text-(--status-info-text)"
            >
              Số tiền hãng chấp nhận không phải là số tiền đã thu hồi.
            </p>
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

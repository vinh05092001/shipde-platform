'use client';

import type { SettlementThreshold } from '@shipde/contracts';
import { BadgeCheck } from 'lucide-react';
import { StatusBadge } from '@/components/ui/StatusBadge';
import type { AccountOptionsState } from '@/features/carriers/accounts/CarrierAccountPicker';
import { carrierAccountLabels } from '@/features/carriers/accounts/useCarrierAccountLabels';
import { formatVnd } from '@/features/finding-cases/case-labels';

function ThresholdCell({
  label,
  value,
  children,
  money = false,
}: {
  label: string;
  value?: string;
  children?: React.ReactNode;
  money?: boolean;
}) {
  return (
    <td
      role="cell"
      className={`min-w-0 px-3 py-2 max-lg:grid max-lg:grid-cols-2 max-lg:items-start max-lg:gap-2 ${money ? 'text-right font-semibold tabular-nums' : ''}`}
    >
      <span
        aria-hidden="true"
        className="clamp-2 text-left text-xs text-(--text-secondary) lg:hidden!"
      >
        {label}
      </span>
      <div className="min-w-0 max-lg:text-right">
        {value !== undefined ? (
          <span className="block truncate" title={value}>
            {value}
          </span>
        ) : (
          children
        )}
      </div>
    </td>
  );
}

const COLUMNS = [
  'Phiên bản',
  'Trạng thái',
  'Tài khoản hãng',
  'Ngưỡng',
  'Hiệu lực từ',
  'Điều khoản HĐ',
  'Thao tác',
];

export function ThresholdVersions({
  items,
  accounts,
  busy,
  onApprove,
}: {
  items: SettlementThreshold[];
  accounts: AccountOptionsState;
  busy: boolean;
  onApprove: (id: string) => void;
}) {
  const label = carrierAccountLabels(accounts);
  return (
    <table role="table" className="block w-full text-left text-sm lg:table lg:table-fixed">
      <caption className="sr-only">Các phiên bản ngưỡng chuyển khoản</caption>
      <thead role="rowgroup" className="max-lg:sr-only">
        <tr role="row" className="text-xs text-(--text-secondary)">
          {COLUMNS.map((label, index) => (
            <th
              key={label}
              role="columnheader"
              scope="col"
              className={`px-3 py-2 font-medium ${index === 3 ? 'text-right' : ''}`}
            >
              {label}
            </th>
          ))}
        </tr>
      </thead>
      <tbody role="rowgroup" className="block space-y-3 lg:table-row-group lg:space-y-0">
        {items.map((item) => {
          const approved = item.status === 'APPROVED';
          const account = label(item.carrier_account_id);
          return (
            <tr
              role="row"
              key={item.id}
              className="block rounded-lg border border-(--border-subtle) lg:table-row lg:rounded-none lg:border-x-0 lg:border-b-0"
            >
              <ThresholdCell label="Phiên bản" value={`v${item.version}`} />
              <ThresholdCell label="Trạng thái">
                <StatusBadge
                  tone={approved ? 'ok' : 'warn'}
                  label={approved ? 'Đã duyệt' : 'Bản nháp'}
                />
              </ThresholdCell>
              <ThresholdCell label="Tài khoản hãng" value={account} />
              <ThresholdCell label="Ngưỡng" money value={formatVnd(item.minimum_remittance_vnd)} />
              <ThresholdCell label="Hiệu lực từ" value={item.effective_from} />
              <ThresholdCell label="Điều khoản HĐ" value={item.source_reference} />
              <ThresholdCell label="Thao tác">
                {approved ? (
                  <span className="clamp-2 text-xs text-(--text-muted)" title="Đã khóa bất biến">
                    Đã khóa bất biến
                  </span>
                ) : (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => onApprove(item.id)}
                    aria-label="Phê duyệt"
                    title="Phê duyệt"
                    className="btn-secondary size-11 justify-center p-0!"
                  >
                    <BadgeCheck aria-hidden="true" size={18} />
                  </button>
                )}
              </ThresholdCell>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

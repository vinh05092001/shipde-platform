'use client';

import { useState, type ReactNode } from 'react';
import {
  Check,
  CheckCheck,
  CircleHelp,
  FileSearch,
  GitBranch,
  ListChecks,
  SearchX,
  Unlink2,
  X,
} from 'lucide-react';
import { CorrelationId } from '@/components/notifications/StatePanels';
import { EmptyState } from '@/components/ui/EmptyState';
import { FilterBar } from '@/components/ui/FilterBar';
import { SectionCard } from '@/components/ui/SectionCard';
import { StatCard } from '@/components/ui/StatCard';
import { StatusBadge, type StatusBadgeProps } from '@/components/ui/StatusBadge';
import type {
  BankExactMatchOutcome,
  BankExactMatchRun,
  BankReferenceMatchLink,
} from './bank-reference-matches-api';

export function TechnicalReference({ value }: { value: string | null }) {
  if (!value) return null;
  return (
    <details className="mt-2 text-meta text-(--text-secondary)">
      <summary className="cursor-pointer">Chi tiết kỹ thuật</summary>
      <CorrelationId value={value} />
    </details>
  );
}

const outcomes = {
  MATCHED: { label: 'Mới ghép', tone: 'ok', icon: Check, count: 'matched_count' },
  ALREADY_MATCHED: {
    label: 'Đã ghép trước',
    tone: 'info',
    icon: CheckCheck,
    count: 'already_matched_count',
  },
  UNLINKED: { label: 'Đã hủy ghép', tone: 'warn', icon: Unlink2, count: 'unlinked_count' },
  AMBIGUOUS: { label: 'Trùng tham chiếu', tone: 'warn', icon: GitBranch, count: 'ambiguous_count' },
  NO_MATCH: { label: 'Chưa khớp', tone: 'warn', icon: CircleHelp, count: 'no_match_count' },
} as const satisfies Record<
  BankExactMatchOutcome['outcome'],
  StatusBadgeProps & { count: keyof BankExactMatchRun }
>;
const statuses = Object.keys(outcomes) as (keyof typeof outcomes)[];

type MatchRow = {
  key: string;
  row_number: number;
  transaction_id: string;
  batch: string | null;
  badge: StatusBadgeProps;
  action?: ReactNode;
};

function MatchTable({
  rows,
  title,
  links = false,
}: {
  rows: MatchRow[];
  title: string;
  links?: boolean;
}) {
  const headers = ['Giao dịch', 'Đợt đối soát', links ? 'Cách ghép' : 'Kết quả'];
  if (links) headers.push('Thao tác');
  return (
    <table aria-label={title} className="block w-full table-fixed text-left text-sm sm:table">
      <thead className="sr-only bg-(--bg-subtle) text-(--text-secondary) sm:not-sr-only sm:table-header-group">
        <tr>
          {headers.map((header) => (
            <th key={header} scope="col" className="px-4 py-2 font-medium">
              {header}
            </th>
          ))}
        </tr>
      </thead>
      <tbody className="block divide-y divide-(--border-card) sm:table-row-group">
        {rows.map((row) => (
          <tr key={row.key} className="grid gap-2 p-4 sm:table-row">
            <td className="min-w-0 sm:px-4 sm:py-2">
              <span className="block truncate font-mono" title={row.transaction_id}>
                {row.transaction_id}
              </span>
              <span className="text-meta text-(--text-secondary)">Dòng {row.row_number}</span>
            </td>
            <td className="min-w-0 sm:px-4 sm:py-2">
              <span className="block truncate font-mono" title={row.batch ?? undefined}>
                <span aria-hidden="true" className="font-sans text-(--text-secondary) sm:hidden">
                  Đợt đối soát ·{' '}
                </span>
                {row.batch ?? '—'}
              </span>
            </td>
            <td className="sm:px-4 sm:py-2">
              <StatusBadge {...row.badge} />
            </td>
            {links && <td className="sm:px-4 sm:py-2">{row.action}</td>}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function LinkRows({
  links,
  disabled,
  onUnlink,
}: {
  links: BankReferenceMatchLink[];
  disabled: boolean;
  onUnlink: (id: string) => void;
}) {
  return (
    <MatchTable
      title="Liên kết tham chiếu"
      links
      rows={links.map((link) => ({
        key: link.id,
        row_number: link.row_number,
        transaction_id: link.transaction_id,
        batch: link.batch_ref,
        badge:
          link.match_kind === 'EXACT_REFERENCE'
            ? { label: 'Khớp chính xác', tone: 'ok', icon: Check }
            : { label: 'Theo gợi ý', tone: 'info', icon: GitBranch },
        action: (
          <button
            type="button"
            className="btn-secondary"
            disabled={disabled}
            title={`Hủy liên kết giao dịch ${link.transaction_id}`}
            aria-label={`Hủy liên kết giao dịch ${link.transaction_id}`}
            onClick={() => onUnlink(link.id)}
          >
            <Unlink2 aria-hidden="true" size={16} />
          </button>
        ),
      }))}
    />
  );
}

export function MatchResults({
  run,
  correlationId,
  onChoose,
}: {
  run: BankExactMatchRun;
  correlationId: string | null;
  onChoose: () => void;
}) {
  const [status, setStatus] = useState<keyof typeof outcomes | ''>('');
  const [search, setSearch] = useState('');
  const clear = () => {
    setStatus('');
    setSearch('');
  };
  const term = search.trim().toLocaleLowerCase('vi');
  const rows = run.outcomes.filter(
    (row) =>
      (!status || row.outcome === status) &&
      [row.transaction_id, row.batch?.batch_ref].some((code) =>
        code?.toLocaleLowerCase('vi').includes(term)
      )
  );
  const filtered = Boolean(status || search);
  return (
    <>
      <div
        role="group"
        aria-label="Lọc kết quả theo trạng thái"
        className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6"
      >
        <StatCard
          label="Dòng hợp lệ"
          value={run.eligible_count}
          tone={run.eligible_count ? 'brand' : 'neutral'}
          icon={ListChecks}
          pressed={!status}
          onClick={() => setStatus('')}
        />
        {statuses.map((key) => {
          const { label, count, icon, tone } = outcomes[key];
          return (
            <StatCard
              key={key}
              label={label}
              value={run[count]}
              icon={icon}
              tone={run[count] ? tone : 'neutral'}
              pressed={status === key}
              onClick={() => setStatus(status === key ? '' : key)}
            />
          );
        })}
      </div>
      <SectionCard
        title="Kết quả ghép"
        description={
          run.outcomes_truncated
            ? 'Số liệu tính trên toàn bộ sao kê. Danh sách chỉ hiện 100 dòng hợp lệ đầu tiên.'
            : 'Các giao dịch theo thứ tự dòng trên sao kê.'
        }
        flush
      >
        <FilterBar
          className="section-card-body"
          idPrefix="match-outcome"
          label="Lọc giao dịch"
          fields={[
            {
              id: 'search',
              kind: 'search',
              label: 'Tìm giao dịch',
              value: search,
              placeholder: 'Mã giao dịch hoặc mã đợt',
              mono: true,
            },
            {
              id: 'status',
              kind: 'segments',
              label: 'Kết quả',
              value: status,
              options: [
                { value: '', label: 'Tất cả', count: run.outcomes.length },
                ...statuses.map((value) => ({
                  value,
                  label: outcomes[value].label,
                  count: run.outcomes.filter((row) => row.outcome === value).length,
                })),
              ],
            },
          ]}
          onChange={(id, value) =>
            id === 'search' ? setSearch(value) : setStatus(value as typeof status)
          }
          onClear={clear}
        />
        {rows.length ? (
          <MatchTable
            title="Kết quả ghép theo dòng"
            rows={rows.map((row) => ({
              key: String(row.row_number),
              row_number: row.row_number,
              transaction_id: row.transaction_id,
              batch: row.batch?.batch_ref ?? null,
              badge: outcomes[row.outcome],
            }))}
          />
        ) : (
          <EmptyState
            variant="plain"
            icon={filtered ? SearchX : FileSearch}
            title={filtered ? 'Không có dòng phù hợp' : 'Không có giao dịch đủ điều kiện'}
            description={
              filtered
                ? 'Hãy đổi bộ lọc để xem các giao dịch khác trong danh sách.'
                : 'Sao kê cần có giao dịch tiền vào với tham chiếu chuyển khoản.'
            }
            action={
              <button type="button" className="btn-secondary" onClick={filtered ? clear : onChoose}>
                {filtered ? (
                  <>
                    <X aria-hidden="true" size={16} />
                    Bỏ bộ lọc
                  </>
                ) : (
                  'Chọn sao kê khác'
                )}
              </button>
            }
          />
        )}
        {correlationId && (
          <div className="px-4 pb-3">
            <TechnicalReference value={correlationId} />
          </div>
        )}
      </SectionCard>
    </>
  );
}

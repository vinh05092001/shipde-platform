import type { BankAllocationList } from '@shipde/contracts';
import {
  AlertTriangle,
  Banknote,
  CircleCheck,
  Files,
  ListFilter,
  Undo2,
  Wallet,
  X,
} from 'lucide-react';
import type { ReactNode } from 'react';
import { EmptyState } from '@/components/ui/EmptyState';
import { SectionCard } from '@/components/ui/SectionCard';
import { StatCard } from '@/components/ui/StatCard';
import { StatusBadge } from '@/components/ui/StatusBadge';
import { formatVnd } from '@/features/finding-cases/case-labels';
import { formatVietnamTime } from '@/features/tracking/timestamp';
import { businessLabel } from './picker-data';

export function AllocationResults({
  list,
  reversingId,
  toggleReversal,
  reversalForm,
  onAllocate,
}: {
  list: BankAllocationList;
  reversingId: string | null;
  toggleReversal: (id: string) => void;
  reversalForm: (id: string) => ReactNode;
  onAllocate: () => void;
}) {
  const pending = list.pending_statement_import_id && (
    <p className="rounded-lg border border-(--border-subtle) bg-(--bg-subtle) p-3 text-sm">
      Có phiên bản bảng kê mới chờ điều chỉnh. Số liệu chỉ thay đổi sau khi mở lại kỳ đối soát.
    </p>
  );
  const side = list.line ?? list.batch;
  if (!side) return pending || null;
  const total = list.line?.amount_vnd ?? list.batch?.net_vnd ?? 0;
  const remaining = side.remaining_vnd;
  return (
    <>
      {pending}
      <div className="grid min-w-0 gap-3 md:grid-cols-3">
        <StatCard
          label={list.line ? 'Số tiền giao dịch' : 'Giá trị ròng của đợt'}
          icon={Banknote}
          value={<span className="break-all">{formatVnd(total)}</span>}
          tone={total === 0 ? 'neutral' : 'info'}
        />
        <StatCard
          label="Đã phân bổ"
          icon={Files}
          value={<span className="break-all">{formatVnd(side.allocated_vnd)}</span>}
          tone={side.allocated_vnd ? 'brand' : 'neutral'}
        />
        <StatCard
          label="Số dư còn lại"
          icon={Wallet}
          value={<span className="break-all">{formatVnd(remaining)}</span>}
          tone={remaining < 0 ? 'risk' : remaining > 0 ? 'ok' : 'neutral'}
        />
      </div>
      {list.batch?.over_allocated && (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-lg border border-(--status-risk-border) bg-(--status-risk-bg) p-3 text-sm text-(--status-risk-text)"
        >
          <AlertTriangle size={18} aria-hidden="true" className="shrink-0" />
          Đã phân bổ vượt giá trị ròng của đợt sau khi bảng kê thay đổi. Người phê duyệt tài chính
          cần hoàn tác phần chênh lệch.
        </div>
      )}
      <SectionCard
        title="Các khoản phân bổ"
        icon={ListFilter}
        flush
        description={
          list.has_more
            ? `Đang hiển thị ${list.items.length} khoản đầu tiên.`
            : `${list.items.length} khoản trong phạm vi bạn được xem.`
        }
      >
        {list.items.length === 0 ? (
          <EmptyState
            variant="plain"
            icon={Files}
            title="Chưa có khoản phân bổ"
            description="Bạn có thể dùng dòng sao kê hoặc đợt vừa tra cứu để lập khoản phân bổ."
            action={
              <button type="button" className="btn-secondary" onClick={onAllocate}>
                Lập phân bổ
              </button>
            }
          />
        ) : (
          <table className="block w-full text-sm md:table md:table-fixed">
            <caption className="sr-only">Các khoản phân bổ đã xác nhận</caption>
            <thead className="sr-only bg-(--bg-subtle) text-left text-xs text-(--text-secondary) md:not-sr-only md:table-header-group">
              <tr>
                <th scope="col" className="w-1/3 px-4 py-3">
                  Đợt đối soát
                </th>
                <th scope="col" className="px-4 py-3">
                  Thời điểm phân bổ
                </th>
                <th scope="col" className="px-4 py-3 text-right">
                  Đã phân bổ
                </th>
                <th scope="col" className="w-16 px-4 py-3">
                  <span className="sr-only">Thao tác</span>
                </th>
              </tr>
            </thead>
            {list.items.map((link) => {
              const open = reversingId === link.id;
              const action = open ? 'Đóng biểu mẫu hoàn tác' : 'Hoàn tác phân bổ';
              const Icon = open ? X : Undo2;
              return (
                <tbody
                  key={link.id}
                  className="block border-t border-(--border-card) md:table-row-group"
                >
                  <tr className="grid min-w-0 grid-cols-2 items-center gap-2 p-4 md:table-row">
                    <td className="min-w-0 md:px-4 md:py-3">
                      <span
                        className="block truncate font-mono font-medium"
                        title={businessLabel(link.batch_ref)}
                      >
                        {businessLabel(link.batch_ref)}
                      </span>
                      <details className="text-xs text-(--text-secondary)">
                        <summary className="cursor-pointer">Chi tiết kỹ thuật</summary>
                        <p className="break-all font-mono">Dòng sao kê: {link.bank_line_id}</p>
                      </details>
                    </td>
                    <td className="text-right text-(--text-secondary) tabular-nums md:px-4 md:py-3 md:text-left">
                      <time dateTime={link.created_at}>{formatVietnamTime(link.created_at)}</time>
                    </td>
                    <td className="text-left md:px-4 md:py-3 md:text-right">
                      <span className="block font-semibold tabular-nums">
                        {formatVnd(link.amount_vnd)}
                      </span>
                      <StatusBadge icon={CircleCheck} tone="ok" label="Đã xác nhận" />
                    </td>
                    <td className="text-right md:px-4 md:py-3">
                      <button
                        type="button"
                        className="btn-secondary"
                        title={action}
                        aria-label={action}
                        aria-expanded={open}
                        onClick={() => toggleReversal(link.id)}
                      >
                        <Icon size={16} aria-hidden="true" />
                      </button>
                    </td>
                  </tr>
                  {open && (
                    <tr className="block md:table-row">
                      <td colSpan={4} className="block bg-(--bg-subtle) p-4 md:table-cell">
                        {reversalForm(link.id)}
                      </td>
                    </tr>
                  )}
                </tbody>
              );
            })}
          </table>
        )}
      </SectionCard>
    </>
  );
}

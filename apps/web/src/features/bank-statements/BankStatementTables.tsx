import type { ReactNode } from 'react';
import { StatusBadge } from '@/components/ui/StatusBadge';
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { formatVnd } from '@/features/finding-cases/case-labels';
import { formatDateTime } from '@/features/shipment-drafts/date-time';
import { bankIssueLabel, bankLineLabels, bankStatusLabels } from '@/lib/labels/bank-statements';
import type { BankStatementImportSummary, BankStatementLine } from './bank-statements-api';

export function IssueLabel({ kind, value }: { kind: 'field' | 'code'; value: string }) {
  const { text, muted } = bankIssueLabel(kind, value);
  return muted ? (
    <span className="font-mono text-meta text-(--text-muted)">{text}</span>
  ) : (
    <>{text}</>
  );
}

type Column<T> = { label: string; cell: (item: T) => ReactNode; numeric?: boolean };

function StatementTable<T>({
  name,
  items,
  rowKey,
  columns,
}: {
  name: string;
  items: T[];
  rowKey: (item: T) => string | number;
  columns: Column<T>[];
}) {
  return (
    <div
      role="region"
      aria-label={name}
      tabIndex={0}
      className="overflow-x-auto focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--border-focus)"
    >
      <table className="w-full max-md:block">
        <TableHeader className="max-md:sr-only">
          <TableRow>
            {columns.map((column) => (
              <TableHead
                key={column.label}
                scope="col"
                className={column.numeric ? 'text-right' : ''}
              >
                {column.label}
              </TableHead>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody className="max-md:grid max-md:gap-3">
          {items.map((item) => (
            <TableRow
              key={rowKey(item)}
              className="max-md:block max-md:rounded-lg max-md:border max-md:border-(--border-card) max-md:p-2"
            >
              {columns.map((column) => (
                <TableCell
                  key={column.label}
                  className={`max-md:flex max-md:items-baseline max-md:justify-between max-md:gap-3 max-md:border-0! max-md:px-2 max-md:py-1.5 ${column.numeric ? 'text-right tabular-nums' : ''}`}
                >
                  <span
                    aria-hidden="true"
                    className="shrink-0 text-meta text-(--text-muted) md:hidden"
                  >
                    {column.label}
                  </span>
                  <div className="min-w-0 wrap-anywhere max-md:text-right">{column.cell(item)}</div>
                </TableCell>
              ))}
            </TableRow>
          ))}
        </TableBody>
      </table>
    </div>
  );
}

export function ImportTable({
  items,
  selectedId,
  onOpen,
}: {
  items: BankStatementImportSummary[];
  selectedId: string | null;
  onOpen: (id: string) => void;
}) {
  return (
    <StatementTable
      name="Lịch sử nhập sao kê ngân hàng"
      items={items}
      rowKey={(item) => item.id}
      columns={[
        {
          label: 'Phiên bản',
          cell: (item) => (
            <>
              <strong>#{item.revision}</strong>
              <p className="text-meta text-(--text-muted)">{formatDateTime(item.created_at)}</p>
            </>
          ),
        },
        { label: 'Tên tệp', cell: (item) => item.file_name },
        {
          label: 'Trạng thái',
          cell: (item) => (
            <StatusBadge
              tone={item.status === 'STAGED' ? 'ok' : 'risk'}
              label={bankStatusLabels[item.status]}
            />
          ),
        },
        { label: 'Tổng dòng', numeric: true, cell: (item) => item.line_count },
        {
          label: 'Tiền vào có thể đối soát',
          numeric: true,
          cell: (item) => item.candidate_line_count,
        },
        {
          label: 'Trùng / lỗi',
          cell: (item) => `${item.duplicate_line_count} trùng / ${item.error_line_count} lỗi`,
        },
        {
          label: 'Thao tác',
          cell: (item) => (
            <button
              type="button"
              className="btn-secondary whitespace-nowrap aria-current:border-(--primary)"
              aria-current={selectedId === item.id ? 'true' : undefined}
              onClick={() => onOpen(item.id)}
            >
              Xem chi tiết
            </button>
          ),
        },
      ]}
    />
  );
}

const lineTones = { VALID: 'ok', WARNING: 'warn', ERROR: 'risk' } as const;
const lineColumns: Column<BankStatementLine>[] = [
  { label: 'Dòng', numeric: true, cell: (line) => line.row_number },
  {
    label: 'Trạng thái',
    cell: (line) => (
      <StatusBadge tone={lineTones[line.status]} label={bankLineLabels[line.status]} />
    ),
  },
  {
    label: 'Mã giao dịch',
    cell: (line) => <span className="font-mono">{line.transaction_id ?? '—'}</span>,
  },
  { label: 'Ghi sổ', cell: (line) => formatDateTime(line.posted_at) ?? '—' },
  { label: 'Chiều', cell: (line) => (line.direction ? bankLineLabels[line.direction] : '—') },
  {
    label: 'Số tiền',
    numeric: true,
    cell: (line) => (
      <span className="whitespace-nowrap font-medium">
        {line.amount_vnd !== null ? formatVnd(line.amount_vnd) : '—'}
      </span>
    ),
  },
  {
    label: 'Tham chiếu',
    cell: (line) => <span className="font-mono">{line.transfer_reference ?? '—'}</span>,
  },
  { label: 'Đối tác (đã che)', cell: (line) => line.counterparty_name_masked ?? '—' },
  {
    label: 'Vấn đề',
    cell: (line) =>
      line.issues.length
        ? line.issues.map((issue, index) => (
            <div key={`${issue.field}-${issue.code}-${index}`}>
              <IssueLabel kind="field" value={issue.field} />:{' '}
              <IssueLabel kind="code" value={issue.code} />
            </div>
          ))
        : 'Không có',
  },
];

export function LineTable({ items }: { items: BankStatementLine[] }) {
  return (
    <StatementTable
      name="Các dòng sao kê ngân hàng"
      items={items}
      rowKey={(line) => line.row_number}
      columns={lineColumns}
    />
  );
}

import Link from 'next/link';
import { useState } from 'react';
import { EmptyState } from '@/components/ui/EmptyState';
import { FilterBar, type FilterField } from '@/components/ui/FilterBar';
import { SectionCard } from '@/components/ui/SectionCard';
import { CARRIER_LABEL } from '../claim-policies/labels';
import type { SessionInvalid } from '../cod-ledger/SessionScreen';
import { emptyFilters, queuePaths, statuses } from './queue';
import { QueueTable } from './QueueTable';
import { useClaimQueue } from './useClaimQueue';

export function ClaimQueue({
  token,
  onSessionInvalid,
}: {
  token: string;
  onSessionInvalid: SessionInvalid;
}) {
  const [filters, setFilters] = useState(emptyFilters);
  const [page, setPage] = useState(1);
  const [searchError, setSearchError] = useState('');
  const [reset, setReset] = useState(0);
  const { list, summary, gate, retry } = useClaimQueue(
    token,
    onSessionInvalid,
    queuePaths(filters, page)
  );
  function apply(changes: Partial<typeof filters>) {
    setPage(1);
    setFilters((previous) => ({ ...previous, ...changes }));
  }
  function clear() {
    setSearchError('');
    setReset((n) => n + 1);
    apply(emptyFilters);
  }
  if (gate === 'replaced')
    return (
      <EmptyState
        kind="error"
        title="Phiên đăng nhập đã thay đổi"
        description="Tải lại trang để xem khiếu nại trong phiên hiện tại."
        action={
          <button type="button" className="btn-secondary" onClick={() => window.location.reload()}>
            Tải lại trang
          </button>
        }
      />
    );
  if (gate === 'forbidden')
    return (
      <EmptyState
        kind="forbidden"
        title="Bạn chưa có quyền xem danh sách khiếu nại"
        description="Liên hệ chủ cửa hàng để được cấp quyền theo dõi khiếu nại."
        action={
          <Link href="/" className="btn-secondary">
            Về trang chính
          </Link>
        }
      />
    );

  const counts = summary.kind === 'loaded' ? summary.data : null;
  const fields: FilterField[] = [
    {
      id: 'status',
      kind: 'segments',
      label: 'Trạng thái',
      value: filters.status,
      options: [
        { value: '', label: 'Tất cả', count: counts?.total },
        ...Object.entries(statuses).map(([value, { label }]) => ({
          value,
          label,
          count: counts?.by_status[value as keyof typeof statuses],
        })),
      ],
    },
    {
      id: 'q',
      kind: 'search',
      label: 'Tìm khiếu nại',
      placeholder: 'Mã vận đơn hoặc mã khiếu nại của hãng',
      value: filters.q,
      enterOnly: true,
      error: searchError,
    },
    {
      id: 'carrier',
      kind: 'select',
      label: 'Hãng vận chuyển',
      value: filters.carrier,
      options: Object.entries(CARRIER_LABEL).map(([value, label]) => ({ value, label })),
    },
    {
      id: 'created_from',
      toId: 'created_to',
      kind: 'date-range',
      label: 'Ngày tạo',
      value: filters.created_from,
      toValue: filters.created_to,
    },
  ];
  const error = list.kind === 'error' ? list : summary.kind === 'error' ? summary : null;
  const filtered = Object.values(filters).some(Boolean);
  const data = list.kind === 'loaded' && counts ? list.data : null;
  return (
    <>
      <FilterBar
        key={reset}
        fields={fields}
        label="Lọc khiếu nại"
        idPrefix="claims"
        onClear={clear}
        onChange={(id, value) => {
          if (id === 'q') {
            const invalid = [...value.trim()].length > 128 || value.includes('\0');
            setSearchError(invalid ? 'Nhập mã hợp lệ, tối đa 128 ký tự.' : '');
            if (invalid) return;
          }
          apply({ [id]: value.trim() });
        }}
        onRangeChange={(_from, created_from, _to, created_to) =>
          apply({ created_from, created_to })
        }
      />
      <SectionCard
        flush
        title="Danh sách khiếu nại"
        description="Hồ sơ cập nhật gần nhất hiển thị trước."
      >
        {error ? (
          <EmptyState
            kind="error"
            variant="plain"
            title="Chưa tải được danh sách khiếu nại"
            description="Dữ liệu vẫn được giữ nguyên, bạn có thể thử tải lại."
            details={error.reference}
            action={
              <button type="button" className="btn-secondary" onClick={retry}>
                Thử tải lại
              </button>
            }
          />
        ) : !data ? (
          <div role="status" className="space-y-3 p-4">
            <span>Đang tải khiếu nại…</span>
            <div aria-hidden="true" className="h-8 animate-pulse rounded bg-(--bg-subtle)" />
          </div>
        ) : !data.items.length ? (
          <EmptyState
            kind={filtered ? 'filtered' : 'first-use'}
            variant="plain"
            title={
              page > 1
                ? 'Trang này không còn hồ sơ'
                : filtered
                  ? 'Không có khiếu nại phù hợp'
                  : 'Chưa có khiếu nại'
            }
            description={
              page > 1
                ? 'Quay về trang đầu để xem danh sách mới nhất.'
                : filtered
                  ? 'Xóa bộ lọc để xem các hồ sơ trong phạm vi của bạn.'
                  : 'Các hồ sơ khiếu nại của cửa hàng sẽ xuất hiện tại đây.'
            }
            action={
              page > 1 ? (
                <button type="button" className="btn-secondary" onClick={() => setPage(1)}>
                  Về trang đầu
                </button>
              ) : (
                <button type="button" className="btn-secondary" onClick={filtered ? clear : retry}>
                  {filtered ? 'Xóa lọc' : 'Tải lại danh sách'}
                </button>
              )
            }
          />
        ) : (
          <>
            <QueueTable items={data.items} />
            {data.total > data.page_size && (
              <nav
                aria-label="Phân trang khiếu nại"
                className="flex flex-wrap items-center justify-between gap-2 border-t border-(--border-card) px-4 py-2"
              >
                <span className="text-sm tabular-nums">
                  {(data.page - 1) * data.page_size + 1}–
                  {(data.page - 1) * data.page_size + data.items.length} / {data.total}
                </span>
                <div className="flex gap-2">
                  <button
                    type="button"
                    className="btn-secondary"
                    disabled={page === 1}
                    onClick={() => setPage(page - 1)}
                  >
                    Trang trước
                  </button>
                  <button
                    type="button"
                    className="btn-secondary"
                    disabled={page >= 100000 || page * data.page_size >= data.total}
                    onClick={() => setPage(page + 1)}
                  >
                    Trang sau
                  </button>
                </div>
              </nav>
            )}
          </>
        )}
      </SectionCard>
    </>
  );
}

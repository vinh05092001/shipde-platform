import { Check, ClipboardList, Clock, Search, Send } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import { EmptyState } from '@/components/ui/EmptyState';
import { FilterBar, type FilterField } from '@/components/ui/FilterBar';
import { SectionCard } from '@/components/ui/SectionCard';
import { StatCard } from '@/components/ui/StatCard';
import { CATEGORY_LABEL, CARRIER_LABEL } from '../claim-policies/labels';
import { isUuid } from '../claim-policies/claim-policies-api';
import type { SessionInvalid } from '../cod-ledger/SessionScreen';
import { emptyFilters, queuePaths, sortDescription, sortOptions, statuses } from './queue';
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
  const { list, summary, gate, retry, assignees } = useClaimQueue(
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
  const statusOptions = [
    { value: '', label: 'Tất cả', count: counts?.total },
    ...Object.entries(statuses).map(([value, { label }]) => ({
      value,
      label,
      count: counts?.by_status[value as keyof typeof statuses],
    })),
  ];
  function applySearch(value: string) {
    const search = value.trim();
    const invalid = [...search].length > 128 || value.includes('\0');
    setSearchError(invalid ? 'Nhập mã hợp lệ, tối đa 128 ký tự.' : '');
    if (!invalid && search !== filters.q) apply({ q: search });
  }
  const fields: FilterField[] = [
    {
      id: 'status',
      kind: 'select',
      label: 'Trạng thái',
      chipOnly: true,
      value: filters.status,
      options: statusOptions,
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
      id: 'type',
      kind: 'select',
      label: 'Loại khiếu nại',
      value: filters.type,
      allLabel: 'Tất cả loại',
      options: Object.entries(CATEGORY_LABEL).map(([value, label]) => ({ value, label })),
    },
    {
      id: 'sort',
      kind: 'select',
      label: 'Sắp xếp',
      value: filters.sort,
      allLabel: 'Mới cập nhật',
      options: Object.entries(sortOptions).map(([value, label]) => ({ value, label })),
    },
    {
      id: 'assignee_id',
      kind: 'select',
      label: 'Người phụ trách',
      advanced: true,
      value: filters.assignee_id,
      disabled: !assignees?.length,
      allLabel: !assignees
        ? 'Đang tải nhân sự…'
        : assignees.length
          ? 'Tất cả nhân sự'
          : 'Chưa có danh sách nhân sự',
      options: (assignees ?? []).map(({ id, name }) => ({
        value: id,
        label: isUuid(name) ? 'Nhân sự chưa có tên hiển thị' : name,
      })),
    },
    {
      id: 'created_from',
      toId: 'created_to',
      kind: 'date-range',
      label: 'Ngày tạo',
      value: filters.created_from,
      toValue: filters.created_to,
      advanced: true,
    },
  ];
  const error = list.kind === 'error' ? list : summary.kind === 'error' ? summary : null;
  const filtered = Object.entries(filters).some(([key, value]) => key !== 'sort' && Boolean(value));
  const data = list.kind === 'loaded' && counts ? list.data : null;
  return (
    <>
      {counts && (
        <section
          aria-label="Tổng quan theo bộ lọc"
          className="grid grid-cols-2 gap-3 xl:grid-cols-4"
        >
          {(
            [
              {
                label: 'Hồ sơ trong phạm vi',
                value: counts.total,
                icon: ClipboardList,
                tone: 'brand',
                hint: 'Theo các bộ lọc chung',
              },
              {
                label: statuses.SUBMITTED.label,
                value: counts.by_status.SUBMITTED,
                icon: Send,
                tone: 'info',
                hint: 'Đã ghi nhận lần gửi',
              },
              {
                label: statuses.IN_REVIEW.label,
                value: counts.by_status.IN_REVIEW,
                icon: Clock,
                tone: 'warn',
                hint: 'Hãng đang xem xét',
              },
              {
                label: statuses.ACCEPTED.label,
                value: counts.by_status.ACCEPTED,
                icon: Check,
                tone: 'ok',
                hint: 'Chưa đồng nghĩa với đã nhận tiền',
              },
            ] as const
          ).map(({ value, tone, ...tile }) => (
            <StatCard
              key={tile.label}
              {...tile}
              value={value}
              valueText={String(value)}
              tone={value === 0 ? 'neutral' : tone}
            />
          ))}
        </section>
      )}
      <SectionCard>
        <FilterBar
          key={reset}
          fields={fields}
          label="Lọc khiếu nại"
          idPrefix="claims"
          onClear={clear}
          onChange={(id, value) => {
            if (id === 'q') applySearch(value);
            else apply({ [id]: value.trim() });
          }}
          onRangeChange={(_from, created_from, _to, created_to) =>
            apply({ created_from, created_to })
          }
          onSubmit={(event) => {
            const search = event.currentTarget.elements.namedItem('q');
            if (search instanceof HTMLInputElement) {
              applySearch(search.value);
              if ([...search.value.trim()].length > 128 || search.value.includes('\0'))
                search.focus();
            }
          }}
          trailing={
            <button type="submit" className="btn-primary" aria-label="Áp dụng mã tìm kiếm">
              <Search aria-hidden="true" size={16} />
              Áp dụng
            </button>
          }
        />
      </SectionCard>
      <fieldset className="flex min-w-0 flex-wrap gap-1">
        <legend className="sr-only">Lọc theo trạng thái</legend>
        {statusOptions.map(({ value, label, count }) => (
          <label
            key={value}
            className="relative inline-flex cursor-pointer items-center gap-1.5 rounded-md px-2 py-1.5 text-sm text-(--text-secondary) has-checked:bg-(--primary-subtle) has-checked:text-(--primary) has-focus-visible:outline-2"
          >
            <input
              className="absolute inset-0 cursor-pointer opacity-0"
              type="radio"
              name="claims-status"
              value={value}
              checked={filters.status === value}
              onChange={() => apply({ status: value })}
            />
            {label}
            {count !== undefined && (
              <span className="rounded-full bg-(--bg-subtle) px-1.5 text-xs tabular-nums">
                {count}
              </span>
            )}
          </label>
        ))}
      </fieldset>
      <SectionCard
        flush
        title="Danh sách hồ sơ"
        description={sortDescription(filters.sort)}
        actions={
          data && (
            <span role="status" className="text-meta tabular-nums">
              {data.total} hồ sơ
            </span>
          )
        }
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
      <p className="text-meta text-(--text-secondary)">Thời gian hiển thị theo giờ Việt Nam.</p>
    </>
  );
}

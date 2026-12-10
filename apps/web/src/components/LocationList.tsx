'use client';

import React, { useId, useRef, useState } from 'react';
import {
  AlertTriangle,
  Lock,
  Building2,
  CheckCircle2,
  Ellipsis,
  PauseCircle,
  Plus,
  RefreshCw,
  Warehouse,
  type LucideIcon,
} from 'lucide-react';
import { PageHeader } from './ui/PageHeader';
import { FilterBar, type FilterField } from './ui/FilterBar';
import { EmptyState } from './ui/EmptyState';
import { StatusBadge } from './ui/StatusBadge';

type Kind = 'branch' | 'warehouse';
const locations = {
  branch: {
    title: 'Chi nhánh',
    description: 'Quản lý điểm gửi hàng và thông tin liên hệ của từng chi nhánh.',
    icon: Building2,
    plural: 'branches',
  },
  warehouse: {
    title: 'Kho hàng',
    description: 'Quản lý điểm lấy hàng, địa chỉ nhận hoàn và lịch lấy hàng của từng kho.',
    icon: Warehouse,
    plural: 'warehouses',
  },
};

export function locationMutationError(error: unknown, fallback: string) {
  if (error instanceof TypeError)
    return 'Không thể kết nối. Kiểm tra kết nối rồi tải lại danh sách.';
  return error instanceof Error && error.message ? error.message : fallback;
}

export function LocationHeader({
  kind,
  onCreate,
  onRefresh,
  loading,
  limit,
  extra,
}: {
  kind: Kind;
  onCreate?: () => void;
  onRefresh?: () => void;
  loading?: boolean;
  limit?: string | null;
  extra?: React.ReactNode;
}) {
  const { title, description, icon, plural } = locations[kind];
  const refreshLabel = 'Làm mới danh sách ' + title.toLowerCase();
  return (
    <PageHeader
      title={title}
      icon={icon}
      description={description}
      secondaryActions={
        <>
          {extra}
          {onRefresh && (
            <button
              type="button"
              className="btn-secondary"
              disabled={loading}
              aria-label={refreshLabel}
              title={refreshLabel}
              data-testid={`refresh-${plural}-button`}
              onClick={onRefresh}
            >
              <RefreshCw aria-hidden size={16} />
            </button>
          )}
        </>
      }
      primaryAction={
        onCreate && (
          <button
            type="button"
            className="btn-primary"
            aria-describedby={limit ? `shop-limit-max_${plural}` : undefined}
            data-testid={`create-${kind}-button`}
            disabled={!!limit}
            onClick={onCreate}
          >
            <Plus aria-hidden size={16} />
            {kind === 'branch' ? 'Thêm chi nhánh' : 'Thêm kho mới'}
          </button>
        )
      }
    />
  );
}

export interface LocationControls {
  fields: FilterField[];
  change: (id: string, value: string) => void;
  clear: () => void;
  savedViews: React.ReactNode;
  pager: React.ReactNode;
}

export function LocationFilters({
  kind,
  status,
  search,
  setSearch,
  setStatus,
  controls,
}: {
  kind: Kind;
  status: string;
  search: string;
  setSearch: (value: string) => void;
  setStatus: (value: string) => void;
  controls?: LocationControls;
}) {
  const noun = locations[kind].title.toLowerCase();
  const options = [
    { value: kind === 'branch' ? 'ACTIVE' : 'active', label: 'Đang hoạt động' },
    { value: kind === 'branch' ? 'INACTIVE' : 'inactive', label: 'Tạm ngưng' },
  ];
  const fields: FilterField[] = controls
    ? []
    : [
        {
          id: 'search',
          kind: 'search',
          label: 'Tìm kiếm ' + noun,
          value: search,
          placeholder: kind === 'branch' ? 'Tên, mã hoặc số điện thoại' : 'Tên, mã hoặc địa chỉ',
        },
      ];
  fields.push(
    {
      id: 'status',
      kind: 'select',
      label: 'Trạng thái',
      value: status === 'ALL' ? '' : status,
      options,
      allLabel: 'Tất cả',
    },
    ...(controls?.fields ?? [])
  );
  return (
    <FilterBar
      idPrefix={kind}
      label={'Lọc danh sách ' + noun}
      fields={fields}
      className="p-4"
      onChange={(id, value) => {
        if (id === 'status') setStatus(value || 'ALL');
        else if (id === 'search') setSearch(value);
        else controls?.change(id, value);
      }}
      onClear={() => {
        if (controls) controls.clear();
        else {
          setSearch('');
          setStatus('ALL');
        }
      }}
    />
  );
}

export function locationQueryFields(
  sort: string,
  limit: number,
  sorts: { value: string; label: string }[],
  sizes: readonly number[],
  disabled: boolean
): FilterField[] {
  return [
    {
      disabled,
      id: 'sort',
      label: 'Sắp xếp',
      kind: 'select',
      value: sort,
      allLabel: sorts[0].label,
      options: sorts.slice(1),
    },
    {
      disabled,
      id: 'page-size',
      label: 'Số dòng mỗi trang',
      kind: 'select',
      value: limit === 20 ? '' : String(limit),
      allLabel: '20',
      options: [...new Set([...sizes, limit])]
        .sort((a, b) => a - b)
        .filter((size) => size !== 20)
        .map((size) => ({ value: String(size), label: String(size) })),
    },
  ];
}

export function LocationStatus({ active, testId }: { active: boolean; testId: string }) {
  return (
    <StatusBadge
      className="rounded-full"
      testId={testId}
      tone={active ? 'ok' : 'warn'}
      icon={active ? CheckCircle2 : PauseCircle}
      label={active ? 'Đang hoạt động' : 'Tạm ngưng'}
    />
  );
}

export function CellText({
  primary,
  secondary,
  secondaryMono = false,
  mono = false,
  hint,
}: {
  primary: string;
  secondary?: string;
  secondaryMono?: boolean;
  mono?: boolean;
  hint?: string;
}) {
  return (
    <div className="min-w-0" title={hint ?? [primary, secondary].filter(Boolean).join(' · ')}>
      <span className={'block truncate font-medium ' + (mono ? 'font-mono' : '')}>{primary}</span>
      {secondary && (
        <span
          className={
            'block truncate text-meta text-(--text-secondary)' + (secondaryMono ? ' font-mono' : '')
          }
        >
          {secondary}
        </span>
      )}
    </div>
  );
}

export interface LocationColumn<T> {
  label: string;
  render: (row: T) => React.ReactNode;
  width?: string;
  action?: boolean;
}

export function LocationTable<T extends { id: string }>({
  rows,
  columns,
  testId,
  rowPrefix,
  label,
}: {
  rows: T[];
  columns: LocationColumn<T>[];
  testId: string;
  rowPrefix: string;
  label: string;
}) {
  return (
    <table
      aria-label={label}
      data-testid={testId}
      className="block w-full table-fixed text-left text-sm lg:table"
    >
      <thead className="sr-only bg-(--bg-subtle) text-meta text-(--text-secondary) lg:not-sr-only lg:table-header-group">
        <tr>
          {columns.map((col) => (
            <th
              scope="col"
              key={col.label}
              className={'px-3 py-2 font-medium ' + (col.width ?? '')}
            >
              <span className="block truncate" title={col.label}>
                {col.label}
              </span>
            </th>
          ))}
        </tr>
      </thead>
      <tbody className="block divide-y divide-(--border-subtle) lg:table-row-group">
        {rows.map((row) => (
          <tr
            key={row.id}
            data-testid={rowPrefix + row.id}
            className="grid min-w-0 grid-cols-2 gap-3 p-4 lg:table-row"
          >
            {columns.map((col) => (
              <td
                key={col.label}
                className={
                  'min-w-0 max-lg:border-0! lg:px-3 lg:py-3 ' +
                  (col.action
                    ? 'col-span-full max-lg:grid justify-items-end text-right lg:text-left'
                    : '')
                }
              >
                <span aria-hidden="true" className="text-meta text-(--text-secondary) lg:hidden">
                  {col.label}
                </span>
                {col.render(row)}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export interface LocationAction {
  label: string;
  icon: LucideIcon;
  testId: string;
  run: () => void;
  disabled?: boolean;
  hint?: string;
}

export function LocationActions({
  name,
  actions,
  rowId,
}: {
  name: string;
  actions: LocationAction[];
  rowId: string;
}) {
  const [open, setOpen] = useState(false);
  const panel = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const button = (action: LocationAction, inline: boolean) => (
    <button
      type="button"
      key={action.testId}
      className={
        inline
          ? 'btn-secondary'
          : 'flex w-full items-center gap-2 rounded-md px-3 py-2 text-left hover:bg-(--bg-subtle) disabled:text-(--text-muted)'
      }
      aria-label={action.label + ' ' + name}
      title={action.hint ?? action.label + ' ' + name}
      data-testid={action.testId}
      disabled={action.disabled}
      onClick={() => {
        if (!inline) {
          setOpen(false);
          trigger.current?.focus();
        }
        action.run();
      }}
    >
      <action.icon aria-hidden size={16} />
      {!inline && action.label}
    </button>
  );
  if (actions.length === 1) return button(actions[0], true);
  if (!actions.length) return null;
  return (
    <div
      className="relative w-fit"
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false);
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          setOpen(false);
          trigger.current?.focus();
        }
      }}
    >
      <button
        type="button"
        ref={trigger}
        data-testid={'location-actions-' + rowId}
        className="btn-secondary"
        aria-expanded={open}
        aria-controls={panel}
        aria-label={'Thao tác với ' + name}
        title={'Thao tác với ' + name}
        onClick={() => setOpen(!open)}
      >
        <Ellipsis aria-hidden size={16} />
      </button>
      <div
        id={panel}
        hidden={!open}
        className="absolute right-0 z-10 min-w-44 rounded-lg border border-(--border-subtle) bg-(--bg-card) p-1 shadow-md"
      >
        {actions.map((action) => button(action, false))}
      </div>
    </div>
  );
}

export function LocationRecovery({
  kind,
  forbidden = false,
  saved,
  reference,
  title,
  description,
  action,
  extra,
}: {
  kind: Kind;
  forbidden?: boolean;
  saved: boolean;
  reference: string | null;
  title: string;
  description: string;
  action: React.ReactNode;
  extra?: React.ReactNode;
}) {
  return (
    <div className="space-y-4">
      <LocationHeader kind={kind} extra={extra} />
      <div role="alert" data-testid={kind + '-list-' + (forbidden ? 'forbidden' : 'error')}>
        <EmptyState
          icon={forbidden ? Lock : AlertTriangle}
          title={title}
          description={description}
          action={action}
        >
          {saved && (
            <p data-testid={kind + '-list-saved'} className="text-sm font-medium">
              Thay đổi {locations[kind].title.toLowerCase()} đã được lưu.
            </p>
          )}
          {reference && (
            <details className="text-meta text-(--text-secondary)">
              <summary className="cursor-pointer">Chi tiết kỹ thuật</summary>
              <p>
                Mã tra cứu: <span className="break-all font-mono">{reference}</span>
              </p>
            </details>
          )}
        </EmptyState>
      </div>
    </div>
  );
}

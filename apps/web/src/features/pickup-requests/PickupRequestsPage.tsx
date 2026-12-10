'use client';

import { PackagePlus, Truck, X } from 'lucide-react';
import Link from 'next/link';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { EmptyState } from '@/components/ui/EmptyState';
import { FilterBar } from '@/components/ui/FilterBar';
import { PageHeader } from '@/components/ui/PageHeader';
import { SectionCard } from '@/components/ui/SectionCard';
import { useAuth } from '@/context/AuthContext';
import { PickupListPanel } from './PickupListPanel';
import { STATUS_LABEL } from './list-labels';
import { isDate, listWarehouseOptions, vietnamToday } from './pickup-list-api';
import type { PickupStatus, WarehouseOption } from './pickup-list-api';
import { asListError, callFor } from './usePickupList';

const STATUSES = Object.keys(STATUS_LABEL) as PickupStatus[];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface PickupFilterValues {
  date: string;
  status: PickupStatus | null;
  warehouseId: string | null;
}

/** Reads the filters from the page address; anything invalid falls back to its default. */
export function readPickupFilters(search: string, today = vietnamToday()): PickupFilterValues {
  const params = new URLSearchParams(search);
  const date = params.get('date') ?? '';
  const status = params.get('status') ?? '';
  const warehouseId = params.get('warehouse_id') ?? '';
  return {
    date: isDate(date) ? date : today,
    status: STATUSES.includes(status as PickupStatus) ? (status as PickupStatus) : null,
    warehouseId: UUID.test(warehouseId) ? warehouseId : null,
  };
}

/** Writes the filters into the address: today's date and empty filters are left out. */
function pickupFilterUrl(filters: PickupFilterValues, today: string): URL {
  const url = new URL(window.location.href);
  for (const [key, value] of [
    ['date', filters.date === today ? null : filters.date],
    ['status', filters.status],
    ['warehouse_id', filters.warehouseId],
  ] as const) {
    if (value) url.searchParams.set(key, value);
    else url.searchParams.delete(key);
  }
  return url;
}

type WarehouseChoices =
  | { phase: 'loading' | 'forbidden' | 'failed' }
  | { phase: 'ready'; options: WarehouseOption[] };

function PickupFilters({
  token,
  merchantId,
  onSignedOut,
}: {
  token: string;
  merchantId: string | null;
  onSignedOut: () => void;
}) {
  // The filters mount only in the browser, after the session is read, so the address is final here.
  const [today] = useState(vietnamToday);
  const [filters, setFilters] = useState(() => readPickupFilters(window.location.search, today));
  const [warehouses, setWarehouses] = useState<WarehouseChoices>(
    merchantId ? { phase: 'loading' } : { phase: 'ready', options: [] }
  );
  const [warehouseAttempt, setWarehouseAttempt] = useState(0);

  useEffect(() => {
    if (!merchantId) return;
    const controller = new AbortController();
    listWarehouseOptions(callFor(token, onSignedOut, controller.signal), merchantId).then(
      (options) => {
        if (!controller.signal.aborted) setWarehouses({ phase: 'ready', options });
      },
      (caught: unknown) => {
        if (controller.signal.aborted) return;
        setWarehouses({ phase: asListError(caught).kind === 'forbidden' ? 'forbidden' : 'failed' });
      }
    );
    return () => controller.abort();
  }, [merchantId, onSignedOut, token, warehouseAttempt]);

  useEffect(() => {
    const restore = () => setFilters(readPickupFilters(window.location.search, today));
    window.addEventListener('popstate', restore);
    return () => window.removeEventListener('popstate', restore);
  }, [today]);

  const options = warehouses.phase === 'ready' ? warehouses.options : [];
  // A warehouse from the address that is not in the user's directory is not applied.
  const unknownWarehouse =
    filters.warehouseId !== null &&
    (warehouses.phase === 'forbidden' ||
      (warehouses.phase === 'ready' && !options.some(({ id }) => id === filters.warehouseId)));
  const { date, status } = filters;
  const warehouseId = unknownWarehouse ? null : filters.warehouseId;
  useEffect(() => {
    // Keep the address in step with the dropped warehouse, without adding a history entry.
    if (unknownWarehouse) {
      const url = pickupFilterUrl({ date, status, warehouseId: null }, today);
      window.history.replaceState(window.history.state, '', url);
    }
  }, [date, status, today, unknownWarehouse]);
  /** Each change the user makes becomes one history entry, so Back and Forward step through them. */
  const apply = (next: Partial<PickupFilterValues>) => {
    const merged = { date, status, warehouseId, ...next };
    setFilters(merged);
    const url = pickupFilterUrl(merged, today);
    if (url.href !== window.location.href) window.history.pushState(null, '', url);
  };
  const filtered = date !== today || status !== null || warehouseId !== null;
  // A warehouse from the address is checked against the directory before the list asks for it,
  // so a slow directory never sends a scoped request that an unknown ID then replaces.
  const awaitingDirectory = filters.warehouseId !== null && warehouses.phase === 'loading';
  return (
    <>
      <SectionCard ariaLabel="Bộ lọc yêu cầu lấy hàng">
        <FilterBar
          idPrefix="pickup"
          label="Lọc yêu cầu lấy hàng"
          fields={[
            {
              id: 'date',
              kind: 'date',
              label: 'Ngày lấy hàng',
              value: date,
              renderControl: (id) => (
                <input
                  id={id}
                  type="date"
                  className="modern-input h-10 w-full rounded-md px-3"
                  value={date}
                  data-testid="pickup-date"
                  onChange={(event) => {
                    if (isDate(event.target.value)) apply({ date: event.target.value });
                  }}
                />
              ),
            },
            {
              id: 'status',
              kind: 'select',
              label: 'Trạng thái',
              value: status ?? '',
              renderControl: (id) => (
                <select
                  id={id}
                  className="modern-input h-10 w-full rounded-md px-3"
                  value={status ?? ''}
                  data-testid="pickup-status-filter"
                  onChange={(event) =>
                    apply({ status: (event.target.value || null) as PickupStatus | null })
                  }
                >
                  <option value="">Tất cả</option>
                  {STATUSES.map((value) => (
                    <option key={value} value={value}>
                      {STATUS_LABEL[value]}
                    </option>
                  ))}
                </select>
              ),
            },
            {
              id: 'warehouse',
              kind: 'select',
              label: 'Kho lấy hàng',
              value: warehouseId ?? '',
              disabled: options.length === 0,
              allLabel: warehouses.phase === 'loading' ? 'Đang tải danh sách kho…' : 'Tất cả kho',
              options: options.map(({ id, name, code }) => ({
                value: id,
                label: name + ' · ' + code,
              })),
            },
          ]}
          onChange={(id, value) => {
            if (id === 'warehouse') apply({ warehouseId: value || null });
          }}
          onClear={() => apply({ date: today, status: null, warehouseId: null })}
          showClear={false}
          trailing={
            filtered && (
              <button
                type="button"
                className="btn-secondary"
                data-testid="pickup-clear-filters"
                onClick={() => apply({ date: today, status: null, warehouseId: null })}
              >
                <X aria-hidden="true" size={16} />
                Xóa bộ lọc
              </button>
            )
          }
        />
        {warehouses.phase === 'ready' && options.length === 0 && (
          <p role="status" className="text-(--text-secondary) text-sm">
            Không có kho để lọc. Bạn vẫn có thể xem yêu cầu theo ngày và trạng thái.
          </p>
        )}
        {warehouses.phase === 'forbidden' && (
          <p role="alert" className="text-(--text-secondary) text-sm">
            Bạn chưa có quyền xem danh sách kho. Bạn vẫn có thể xem yêu cầu theo ngày và trạng thái.
          </p>
        )}
        {warehouses.phase === 'failed' && (
          <div role="alert" className="flex flex-wrap items-center gap-2 text-sm">
            <p>Không tải được kho lấy hàng. Bạn vẫn có thể xem danh sách yêu cầu.</p>
            <button
              type="button"
              className="btn-secondary"
              onClick={() => {
                setWarehouses({ phase: 'loading' });
                setWarehouseAttempt((attempt) => attempt + 1);
              }}
            >
              Thử tải lại kho
            </button>
          </div>
        )}
      </SectionCard>
      {awaitingDirectory ? (
        <p
          role="status"
          className="text-(--text-secondary) text-sm"
          data-testid="pickup-awaiting-warehouses"
        >
          Đang kiểm tra kho lấy hàng…
        </p>
      ) : (
        <PickupListPanel
          key={JSON.stringify([date, status, warehouseId])}
          date={date}
          status={status}
          warehouseId={warehouseId}
          token={token}
          onSignedOut={onSignedOut}
        />
      )}
    </>
  );
}

/** `/pickups` (SCR-PICK-01): the daily list and its date, status and warehouse filters. */
export function PickupRequestsPage() {
  const { token, merchant, isHydrating, logout } = useAuth();
  // AuthContext hands out a new logout each render; a stable callback keeps the list from refetching.
  const logoutRef = useRef(logout);
  useEffect(() => {
    logoutRef.current = logout;
  });
  const signOut = useCallback(() => logoutRef.current(), []);
  if (isHydrating) return null;
  const merchantId = merchant?.id ?? null;
  return (
    <main className="console-page mx-auto max-w-5xl space-y-4">
      <PageHeader
        title="Yêu cầu lấy hàng"
        icon={Truck}
        primaryAction={
          token && (
            <Link className="btn-primary" href="/pickups/new" data-testid="pickup-create-link">
              <PackagePlus aria-hidden="true" size={16} />
              Tạo yêu cầu lấy hàng
            </Link>
          )
        }
      />
      {token ? (
        <PickupFilters
          key={JSON.stringify([token, merchantId])}
          token={token}
          merchantId={merchantId}
          onSignedOut={signOut}
        />
      ) : (
        <SectionCard ariaLabel="Phiên đăng nhập">
          <div role="alert" data-testid="pickup-signed-out">
            <EmptyState
              variant="plain"
              kind="forbidden"
              title="Bạn cần đăng nhập lại"
              description="Phiên đăng nhập đã hết hạn hoặc bạn chưa đăng nhập. Không có gì bị hủy."
              action={
                <Link className="btn-secondary" href="/">
                  Đăng nhập
                </Link>
              }
            />
          </div>
        </SectionCard>
      )}
    </main>
  );
}

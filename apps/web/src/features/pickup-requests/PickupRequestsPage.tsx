'use client';

import Link from 'next/link';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useAuth } from '@/context/AuthContext';
import { PickupListPanel } from './PickupListPanel';
import { STATUS_LABEL } from './list-labels';
import { isDate, listWarehouseOptions, vietnamToday } from './pickup-list-api';
import type { PickupStatus, WarehouseOption } from './pickup-list-api';
import { asListError, callFor } from './usePickupList';

const STATUSES = Object.keys(STATUS_LABEL) as PickupStatus[];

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
  const [date, setDate] = useState(vietnamToday);
  const [status, setStatus] = useState<PickupStatus | null>(null);
  const [warehouseId, setWarehouseId] = useState<string | null>(null);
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

  const options = warehouses.phase === 'ready' ? warehouses.options : [];
  return (
    <>
      <div className="flex flex-wrap items-end gap-3 text-sm">
        <label className="space-y-1">
          <span className="block font-medium">Ngày lấy hàng</span>
          <input
            type="date"
            className="modern-input"
            value={date}
            data-testid="pickup-date"
            onChange={(e) => {
              if (isDate(e.target.value)) setDate(e.target.value);
            }}
          />
        </label>
        <label className="space-y-1">
          <span className="block font-medium">Trạng thái</span>
          <select
            className="modern-input"
            value={status ?? ''}
            data-testid="pickup-status-filter"
            onChange={(e) => setStatus((e.target.value || null) as PickupStatus | null)}
          >
            <option value="">Tất cả</option>
            {STATUSES.map((s) => (
              <option key={s} value={s}>
                {STATUS_LABEL[s]}
              </option>
            ))}
          </select>
        </label>
        <label className="min-w-0 max-w-full space-y-1">
          <span className="block font-medium">Kho lấy hàng</span>
          <select
            className="modern-input w-full sm:max-w-88"
            value={warehouseId ?? ''}
            disabled={options.length === 0}
            onChange={(event) => setWarehouseId(event.target.value || null)}
          >
            <option value="">
              {warehouses.phase === 'loading' ? 'Đang tải danh sách kho…' : 'Tất cả kho'}
            </option>
            {options.map(({ id, name, code }) => (
              <option key={id} value={id}>
                {name} · {code}
              </option>
            ))}
          </select>
        </label>
        <Link className="btn-primary" href="/pickups/new" data-testid="pickup-create-link">
          Tạo yêu cầu lấy hàng
        </Link>
      </div>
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
      <PickupListPanel
        key={JSON.stringify([date, status, warehouseId])}
        date={date}
        status={status}
        warehouseId={warehouseId}
        token={token}
        onSignedOut={onSignedOut}
      />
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
    <main className="mx-auto max-w-5xl space-y-4 px-4 py-8 sm:px-6">
      <h1 className="text-2xl font-bold">Yêu cầu lấy hàng</h1>
      {token ? (
        <PickupFilters
          key={JSON.stringify([token, merchantId])}
          token={token}
          merchantId={merchantId}
          onSignedOut={signOut}
        />
      ) : (
        <div
          role="alert"
          data-testid="pickup-signed-out"
          className="modern-card max-w-3xl space-y-2 p-5 text-sm"
        >
          <p>Phiên đăng nhập đã hết hạn hoặc bạn chưa đăng nhập. Không có gì bị hủy.</p>
          <Link className="btn-secondary" href="/">
            Đăng nhập
          </Link>
        </div>
      )}
    </main>
  );
}

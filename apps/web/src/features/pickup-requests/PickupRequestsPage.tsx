'use client';

import Link from 'next/link';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useAuth } from '@/context/AuthContext';
import { STATUS_LABEL } from './list-labels';
import { isDate, type PickupStatus, vietnamToday } from './pickup-list-api';
import { PickupListPanel } from './PickupListPanel';

const STATUSES = Object.keys(STATUS_LABEL) as PickupStatus[];

/** `/pickups` (SCR-PICK-01, FEAT-PUP-01 Slice B1, D13): date and status filters over the list. */
export function PickupRequestsPage() {
  const { token, isHydrating, logout } = useAuth();
  const [date, setDate] = useState(vietnamToday);
  const [status, setStatus] = useState<PickupStatus | null>(null);
  // AuthContext hands out a new logout each render; a stable callback keeps the list from refetching.
  const logoutRef = useRef(logout);
  useEffect(() => {
    logoutRef.current = logout;
  });
  const signOut = useCallback(() => logoutRef.current(), []);
  if (isHydrating) return null;
  return (
    <main className="mx-auto max-w-5xl space-y-4 px-4 py-8 sm:px-6">
      <h1 className="text-2xl font-bold">Yêu cầu lấy hàng</h1>
      {token ? (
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
            <Link className="btn-primary" href="/pickups/new" data-testid="pickup-create-link">
              Tạo yêu cầu lấy hàng
            </Link>
          </div>
          <PickupListPanel
            key={`${token}:${date}:${status ?? ''}`}
            date={date}
            status={status}
            token={token}
            onSignedOut={signOut}
          />
        </>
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

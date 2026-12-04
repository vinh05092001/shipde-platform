'use client';

import React from 'react';
import Link from 'next/link';
import { useAuth } from '@/context/AuthContext';
import { PickupHandoverPanel } from './PickupHandoverPanel';

/** `/pickups/{id}/handover` (FEAT-PUP-02 Slice B, D8). */
export function PickupHandoverPage({ requestId }: { requestId: string }) {
  const { token, isHydrating, logout } = useAuth();
  if (isHydrating) return null;
  return (
    <main className="mx-auto max-w-5xl space-y-4 px-4 py-8 sm:px-6">
      <h1 className="text-2xl font-bold">Bàn giao lấy hàng</h1>
      {token ? (
        <PickupHandoverPanel
          key={`${token}:${requestId}`}
          requestId={requestId}
          token={token}
          onSignedOut={logout}
        />
      ) : (
        <div
          role="alert"
          data-testid="handover-signed-out"
          className="modern-card max-w-3xl space-y-2 p-5 text-sm"
        >
          <p>Phiên đăng nhập đã hết hạn hoặc bạn chưa đăng nhập. Không có gì được ghi nhận.</p>
          <Link className="btn-secondary" href="/">
            Đăng nhập
          </Link>
        </div>
      )}
    </main>
  );
}

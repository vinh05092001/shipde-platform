'use client';

import Link from 'next/link';
import React from 'react';
import { useAuth } from '@/context/AuthContext';
import { OrderIngestionPanel } from './OrderIngestionPanel';

/** `/orders/ingestions` (FEAT-SRC-02 Slice B, D20). */
export function OrderIngestionPage() {
  const { token, isHydrating, logout } = useAuth();
  if (isHydrating) return null;
  return (
    <main className="mx-auto max-w-5xl space-y-4 px-4 py-8 sm:px-6">
      <header className="space-y-1">
        <h1 className="text-2xl font-bold">Nhận đơn từ OMS/POS</h1>
        <p className="text-sm text-(--text-secondary)">
          Gửi một lô đơn xuất từ OMS/POS và xem kết quả từng dòng. Mỗi đơn chỉ được tạo một lần theo
          mã đơn nguồn.
        </p>
      </header>
      {token ? (
        <OrderIngestionPanel key={token} token={token} onSignedOut={logout} />
      ) : (
        <div
          role="alert"
          data-testid="ingest-signed-out"
          className="modern-card max-w-3xl space-y-2 p-5 text-sm"
        >
          <p>Phiên đăng nhập đã hết hạn hoặc bạn chưa đăng nhập.</p>
          <Link className="btn-secondary" href="/">
            Đăng nhập
          </Link>
        </div>
      )}
    </main>
  );
}

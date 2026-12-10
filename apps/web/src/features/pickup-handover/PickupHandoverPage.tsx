'use client';

import React from 'react';
import Link from 'next/link';
import { Truck } from 'lucide-react';
import { EmptyState } from '@/components/ui/EmptyState';
import { PageHeader } from '@/components/ui/PageHeader';
import { useAuth } from '@/context/AuthContext';
import { PickupHandoverPanel } from './PickupHandoverPanel';

/** `/pickups/{id}/handover` (FEAT-PUP-02 Slice B, D8). */
export function PickupHandoverPage({ requestId }: { requestId: string }) {
  const { token, isHydrating, logout } = useAuth();
  if (isHydrating) return null;
  return (
    <main className="console-page console-stack min-w-0 md:p-6!">
      <PageHeader title="Bàn giao lấy hàng" icon={Truck} />
      {token ? (
        <PickupHandoverPanel
          key={`${token}:${requestId}`}
          requestId={requestId}
          token={token}
          onSignedOut={logout}
        />
      ) : (
        <EmptyState
          kind="error"
          testId="handover-signed-out"
          title="Phiên đăng nhập đã hết hạn hoặc bạn chưa đăng nhập. Không có gì được ghi nhận."
          action={
            <Link className="btn-secondary" href="/">
              Đăng nhập
            </Link>
          }
        />
      )}
    </main>
  );
}

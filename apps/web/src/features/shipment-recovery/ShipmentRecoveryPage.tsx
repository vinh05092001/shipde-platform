'use client';

import Link from 'next/link';
import React from 'react';
import { useAuth } from '@/context/AuthContext';
import { ShipmentRecoveryPanel } from './ShipmentRecoveryPanel';

/**
 * `/shipments/drafts/{id}/recovery`: the recovery panel on its own route until SCR-QUOTE-01
 * (FEAT-QTE-01) exists to mount it (FEAT-AVL-02 D9.1).
 */
export function ShipmentRecoveryPage({ draftId }: { draftId: string }) {
  const { token, isHydrating, logout } = useAuth();
  if (isHydrating) return null;
  return (
    <div className="flex flex-col gap-4">
      <h1 className="text-lg font-semibold text-[var(--text-primary)]">Lựa chọn vận chuyển</h1>
      {token ? (
        <ShipmentRecoveryPanel draftId={draftId} token={token} onSignedOut={logout} />
      ) : (
        <div
          role="alert"
          data-testid="recovery-signed-out"
          className="max-w-3xl space-y-2 rounded-lg border border-[var(--status-warn-border)] bg-[var(--status-warn-bg)] p-3 text-sm text-[var(--status-warn-text)]"
        >
          <p>Phiên đăng nhập đã hết hạn hoặc bạn chưa đăng nhập. Bản nháp vẫn được giữ nguyên.</p>
          <Link className="btn-secondary" href="/">
            Đăng nhập
          </Link>
        </div>
      )}
    </div>
  );
}

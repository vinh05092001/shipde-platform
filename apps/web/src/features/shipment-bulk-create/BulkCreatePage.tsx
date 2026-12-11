'use client';

import { readBrowserSession } from '@/lib/session-transport';
import Link from 'next/link';
import React, { useCallback, useEffect } from 'react';
import { useAuth } from '@/context/AuthContext';
import { dropOtherBulkSessions } from './bulk-store';
import { BulkCreatePanel } from './BulkCreatePanel';

/** The session the next request in this tab would carry; logout() removes it before re-render. */
function liveToken(): string | null {
  try {
    return readBrowserSession();
  } catch {
    return null;
  }
}

/** `/shipment-drafts/bulk-create`: send the selected drafts as one bulk job (FEAT-SHP-03 B). */
export function BulkCreatePage() {
  const { token, isHydrating, logout } = useAuth();
  // A 401 signs out only if it answered the session still stored (as on SCR-SHIP-01).
  const onExpired = useCallback(() => {
    if (token && liveToken() === token) logout();
  }, [token, logout]);
  // D15, D17: another session's selection and batch are never read or resent under this one.
  useEffect(() => {
    if (!isHydrating) dropOtherBulkSessions(token);
  }, [isHydrating, token]);
  if (isHydrating) return null;
  return (
    <div className="flex max-w-3xl flex-col gap-4">
      <h1 className="text-lg font-semibold text-[var(--text-primary)]">
        Gửi tạo vận đơn hàng loạt
      </h1>
      {token ? (
        <BulkCreatePanel key={token} token={token} onExpired={onExpired} />
      ) : (
        <div role="alert" data-testid="bulk-signed-out" className="space-y-2 text-sm">
          <p>Phiên đăng nhập đã hết hạn hoặc bạn chưa đăng nhập. Đăng nhập lại để gửi hàng loạt.</p>
          <Link className="btn-secondary" href="/" onClick={logout}>
            Đăng nhập
          </Link>
        </div>
      )}
    </div>
  );
}

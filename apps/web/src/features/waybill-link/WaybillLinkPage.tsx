'use client';

import { readBrowserSession } from '@/lib/session-transport';
import Link from 'next/link';
import React, { useCallback } from 'react';
import { useAuth } from '@/context/AuthContext';
import { WaybillLinkForm } from './WaybillLinkForm';

/** The session the next request in this tab would carry; logout() removes it before re-render. */
function liveToken(): string | null {
  try {
    return readBrowserSession();
  } catch {
    return null;
  }
}

/** `/shipment-drafts/{id}/waybill-link` (SCR-SHIP-01, FEAT-SHP-04 Slice B, D10a). */
export function WaybillLinkPage({ id }: { id: string }) {
  const { token, isHydrating, logout } = useAuth();
  // A 401 signs out only if it answered the session still stored; a stale tab's 401 must not
  // end a newer sign-in.
  const onExpired = useCallback(() => {
    if (token && liveToken() === token) logout();
  }, [token, logout]);
  if (isHydrating) return null;
  return (
    <div className="flex flex-col gap-4">
      <h1 className="text-lg font-semibold text-[var(--text-primary)]">Liên kết vận đơn đã tạo</h1>
      {token ? (
        // Remounted per session, so nothing typed or frozen in one session reaches another.
        <WaybillLinkForm key={token} draftId={id} token={token} onExpired={onExpired} />
      ) : (
        <div role="alert" data-testid="link-signed-out" className="max-w-3xl space-y-2 text-sm">
          <p>
            Phiên đăng nhập đã hết hạn hoặc bạn chưa đăng nhập. Đăng nhập lại rồi mở lại bản nháp để
            xem vận đơn đã được liên kết hay chưa.
          </p>
          <Link className="btn-secondary" href="/" onClick={logout}>
            Đăng nhập
          </Link>
        </div>
      )}
    </div>
  );
}

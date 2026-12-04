'use client';

import React, { useCallback } from 'react';
import { SignInPanel } from '@/components/notifications/StatePanels';
import { useAuth } from '@/context/AuthContext';
import { CatalogRevisions } from '@/features/admin-catalog/CatalogRevisions';
import { storedToken } from '@/features/admin-jobs/outbox-api';
import { useStoredToken } from '@/features/admin-jobs/useOutboxEvents';

/**
 * FEAT-ADM-01 Slice B: Quản trị Ship Dễ → danh mục hãng vận chuyển. The API decides who may read
 * the catalog inventory (an active PLATFORM_ADMIN without a shop); the screen shows its answer and
 * never guesses access from the login profile (D13).
 */
export default function AdminCatalogPage() {
  const { token, isHydrating, logout } = useAuth();
  const stored = useStoredToken();
  // Only the session that got the 401 may be dropped: a newer login in another tab stays.
  const endSession = useCallback(() => {
    if (token !== null && storedToken() === token) logout();
  }, [token, logout]);
  const signIn = useCallback(
    (event?: React.MouseEvent) => {
      const now = storedToken();
      if (now === null || now === token) {
        logout();
        return;
      }
      // Another tab signed in: AuthProvider still holds this tab's old session and reads storage
      // only on mount, so a client-side link would reopen the old account. Load the page afresh.
      event?.preventDefault();
      window.location.assign('/');
    },
    [token, logout]
  );
  if (isHydrating) return null;
  const active = token !== null && stored === token ? token : null;
  return (
    <main className="mx-auto max-w-6xl space-y-6 px-4 py-8 sm:px-6">
      <div className="space-y-1">
        <h1 className="text-2xl font-bold">Danh mục hãng vận chuyển</h1>
        <p className="text-sm text-(--text-secondary)">
          Các phiên bản danh mục, mới nhất trước, với số dòng của từng bảng. Phiên bản đang phục vụ
          cửa hàng được đánh dấu. Trang này chỉ để xem; không có dữ liệu nào bị thay đổi.
        </p>
      </div>
      {active ? (
        <CatalogRevisions key={active} token={active} onSessionInvalid={endSession} />
      ) : (
        <div data-testid="signed-out">
          <SignInPanel onSignIn={signIn} />
        </div>
      )}
    </main>
  );
}

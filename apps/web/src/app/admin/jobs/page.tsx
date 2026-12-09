'use client';

import React, { useCallback } from 'react';
import Link from 'next/link';
import { SignInPanel } from '@/components/notifications/StatePanels';
import { useAuth } from '@/context/AuthContext';
import { storedToken } from '@/features/admin-jobs/outbox-api';
import { OutboxQueue } from '@/features/admin-jobs/OutboxQueue';
import { useStoredToken } from '@/features/admin-jobs/useOutboxEvents';

/**
 * FEAT-ADM-02 Slice B: Quản trị Ship Dễ → Job/queue. The API decides who may read the queue
 * (an active PLATFORM_ADMIN without a shop); the screen shows its answer and never guesses access
 * from the login profile. Nothing about a 401 is kept, so a remount after logout loses nothing.
 */
export default function AdminJobsPage() {
  const { token, isHydrating, logout, user } = useAuth();
  // QA 09/12 (P2): notification recovery is the shop owner's screen and answers 403 to a platform
  // admin, so the link is offered only to the other sessions this page may render for.
  const deliveriesLink = String(user?.role ?? '') !== 'PLATFORM_ADMIN';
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
      <header className="space-y-1">
        <h1 className="text-2xl font-bold">Hàng đợi xử lý nền</h1>
        <p className="text-sm text-(--text-secondary)">
          Sự kiện đang chờ, đang xử lý và đã hết lượt thử, cũ nhất trước. Nội dung sự kiện và lỗi
          không được hiển thị; gửi mã tương quan cho kỹ thuật khi cần điều tra.
        </p>
        {deliveriesLink && (
          <Link
            href="/admin/jobs/notification-deliveries"
            className="text-sm font-semibold underline"
          >
            Khôi phục email thông báo
          </Link>
        )}
      </header>
      {active ? (
        <OutboxQueue key={active} token={active} onSessionInvalid={endSession} />
      ) : (
        <div data-testid="signed-out">
          <SignInPanel onSignIn={signIn} />
        </div>
      )}
    </main>
  );
}

'use client';

import React from 'react';
import Link from 'next/link';
import { Lock } from 'lucide-react';
import { useAuth } from '@/context/AuthContext';
import { AuditLogScreen } from '@/features/audit-log/AuditLogScreen';
import { storedSessionToken } from '@/features/branch-activity/api';
import { useStoredSessionToken } from '@/features/branch-activity/useBranchActivity';

/** SCR-AUDIT-01 `/admin/audit` (FEAT-ADM-03 Slice B). The API decides who may read the log. */
export default function AuditLogPage() {
  const { logout } = useAuth();
  const token = useStoredSessionToken();
  // Log out only while the session that was refused is still the stored one: a newer sign-in in
  // another tab must survive this tab's stale answer.
  const signIn = (refused: string) => () => {
    if (storedSessionToken() === refused) logout();
  };

  return (
    <main className="mx-auto max-w-6xl space-y-6 px-4 py-8 sm:px-6">
      <header>
        <h1 className="text-2xl font-bold">Nhật ký kiểm toán</h1>
        <p className="mt-1 text-sm text-(--text-secondary)">
          Ai đã làm gì, với đối tượng nào và khi nào trong cửa hàng. Nhật ký chỉ đọc, mới nhất
          trước.
        </p>
      </header>
      {token ? (
        <AuditLogScreen key={token} token={token} onSignIn={signIn(token)} />
      ) : (
        <section role="alert" data-testid="audit-signed-out" className="modern-card space-y-2 p-5">
          <h2 className="flex items-center gap-2 font-semibold">
            <Lock aria-hidden="true" className="h-4 w-4 text-(--status-warn-text)" />
            Bạn chưa đăng nhập
          </h2>
          <p className="text-sm text-(--text-secondary)">Đăng nhập để xem nhật ký kiểm toán.</p>
          <Link
            href="/"
            className="btn-primary inline-flex h-10 items-center gap-2 rounded-md px-4"
            onClick={logout}
          >
            Đăng nhập
          </Link>
        </section>
      )}
    </main>
  );
}

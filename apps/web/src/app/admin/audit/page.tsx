'use client';

import { PermissionGate, useIsPlatformAdmin } from '@/components/shell/PermissionGate';
import React from 'react';
import Link from 'next/link';
import { EmptyState } from '@/components/ui/EmptyState';
import { PageHeader } from '@/components/ui/PageHeader';
import { History, Lock, Store } from 'lucide-react';
import { useAuth } from '@/context/AuthContext';
import { AuditLogScreen } from '@/features/audit-log/AuditLogScreen';
import { storedSessionToken } from '@/features/branch-activity/api';
import { useStoredSessionToken } from '@/features/branch-activity/useBranchActivity';

/** SCR-AUDIT-01 `/admin/audit` (FEAT-ADM-03 Slice B). The API decides who may read the log. */
export default function AuditLogPage() {
  const { logout } = useAuth();
  // QA 09/12 (P2): this is the shop's own log and the API refuses a platform admin, who reads a
  // shop's log from Quản lý cửa hàng under the shop's support consent. Say so; send nothing.
  const platformAdmin = useIsPlatformAdmin();
  const token = useStoredSessionToken();
  // Log out only while the session that was refused is still the stored one: a newer sign-in in
  // another tab must survive this tab's stale answer.
  const signIn = (refused: string) => () => {
    if (storedSessionToken() === refused) logout();
  };

  const screen = (
    <main className="console-page space-y-4 md:px-6!">
      <PageHeader
        icon={History}
        title="Nhật ký kiểm toán"
        description="Tra cứu người thực hiện và những thay đổi đã ghi nhận trong cửa hàng."
      />
      {platformAdmin ? (
        <EmptyState
          icon={Store}
          testId="audit-platform-admin"
          title="Nhật ký này dành cho thành viên cửa hàng"
          description="Chọn cửa hàng đã cấp quyền hỗ trợ để xem nhật ký của cửa hàng đó."
          action={
            <Link
              href="/admin/shops"
              className="btn-secondary inline-flex h-10 items-center gap-2 rounded-md px-4"
            >
              Đến Quản lý cửa hàng
            </Link>
          }
        />
      ) : token ? (
        <AuditLogScreen key={token} token={token} onSignIn={signIn(token)} />
      ) : (
        <div role="alert">
          <EmptyState
            icon={Lock}
            testId="audit-signed-out"
            title="Bạn chưa đăng nhập"
            description="Đăng nhập để xem nhật ký kiểm toán."
            action={
              <Link
                href="/"
                className="btn-primary inline-flex h-10 items-center gap-2 rounded-md px-4"
                onClick={logout}
              >
                Đăng nhập
              </Link>
            }
          />
        </div>
      )}
    </main>
  );
  return platformAdmin ? (
    screen
  ) : (
    <PermissionGate title="Nhật ký kiểm toán" permission="audit:view">
      {screen}
    </PermissionGate>
  );
}

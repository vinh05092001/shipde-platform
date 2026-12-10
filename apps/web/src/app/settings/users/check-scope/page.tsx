'use client';

import { ShieldCheck, LogIn } from 'lucide-react';
import { PageHeader } from '@/components/ui/PageHeader';
import { EmptyState } from '@/components/ui/EmptyState';
import Link from 'next/link';
import React from 'react';
import { useAuth } from '@/context/AuthContext';
import { ScopeCheckPanel } from '@/features/scope-check/ScopeCheckPanel';

/** `/settings/users/check-scope` (FEAT-RBAC-02 Slice B2, BR-SCOPE-05). */
export default function UserScopeCheckPage() {
  const { token, isHydrating, logout, user } = useAuth();
  if (isHydrating) return null;
  return (
    <main className="console-page px-4! md:px-6! space-y-4">
      <PageHeader
        icon={ShieldCheck}
        title="Kiểm tra phạm vi quyền hạn"
        description="Kiểm tra quyền truy cập của bạn theo chi nhánh, kho hàng hoặc tài khoản vận chuyển."
        secondaryActions={
          <Link href="/settings/users" className="btn-secondary">
            Quản lý nhân viên
          </Link>
        }
      />
      {token ? (
        <ScopeCheckPanel key={token} token={token} user={user} onSignedOut={logout} />
      ) : (
        <div role="alert" data-testid="scope-check-signed-out">
          <EmptyState
            icon={LogIn}
            title="Bạn cần đăng nhập"
            description="Đăng nhập để kiểm tra phạm vi của tài khoản."
            action={
              <Link className="btn-secondary" href="/">
                Đăng nhập
              </Link>
            }
          />
        </div>
      )}
    </main>
  );
}

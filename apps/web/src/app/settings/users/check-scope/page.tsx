'use client';

import Link from 'next/link';
import React from 'react';
import { useAuth } from '@/context/AuthContext';
import { ScopeCheckPanel } from '@/features/scope-check/ScopeCheckPanel';

/** `/settings/users/check-scope` (FEAT-RBAC-02 Slice B2, BR-SCOPE-05). */
export default function UserScopeCheckPage() {
  const { token, isHydrating, logout } = useAuth();
  if (isHydrating) return null;
  return (
    <main className="mx-auto max-w-5xl space-y-4 px-4 py-8 sm:px-6">
      <header className="space-y-1">
        <h1 className="text-2xl font-bold">Kiểm tra phạm vi quyền hạn</h1>
        <p className="text-sm text-(--text-secondary)">
          Xác minh quyền truy cập thực tế của phiên hiện tại theo chi nhánh, kho hàng và tài khoản
          vận chuyển trực tiếp từ máy chủ.
        </p>
      </header>
      {token ? (
        <ScopeCheckPanel key={token} token={token} onSignedOut={logout} />
      ) : (
        <div
          role="alert"
          data-testid="scope-check-signed-out"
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

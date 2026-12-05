'use client';

import Link from 'next/link';
import React, { useCallback, useEffect, useRef } from 'react';
import { useAuth } from '@/context/AuthContext';
import { PickupCreateForm } from './PickupCreateForm';

/** `/pickups/new` (SCR-PICK-01, FEAT-PUP-01 Slice B2, D16): the create form for the selected shipments. */
export function PickupCreatePage({ rawIds }: { rawIds: string }) {
  const { token, isHydrating, logout } = useAuth();
  // AuthContext hands out a new logout each render; a stable callback keeps the form's hook stable.
  const logoutRef = useRef(logout);
  useEffect(() => {
    logoutRef.current = logout;
  });
  const signOut = useCallback(() => logoutRef.current(), []);
  if (isHydrating) return null;
  return (
    <main className="mx-auto max-w-3xl space-y-4 px-4 py-8 sm:px-6">
      <h1 className="text-2xl font-bold">Tạo yêu cầu lấy hàng</h1>
      {token ? (
        <PickupCreateForm key={token} rawIds={rawIds} token={token} onSignedOut={signOut} />
      ) : (
        <div
          role="alert"
          data-testid="pickup-signed-out"
          className="modern-card space-y-2 p-5 text-sm"
        >
          <p>
            Phiên đăng nhập đã hết hạn hoặc bạn chưa đăng nhập. Sau khi đăng nhập lại, yêu cầu chưa
            được xác nhận sẽ được điền lại để gửi lại.
          </p>
          <Link className="btn-secondary" href="/">
            Đăng nhập
          </Link>
        </div>
      )}
    </main>
  );
}

'use client';

import { PackagePlus } from 'lucide-react';
import Link from 'next/link';
import React, { useCallback, useEffect, useRef } from 'react';
import { EmptyState } from '@/components/ui/EmptyState';
import { PageHeader } from '@/components/ui/PageHeader';
import { SectionCard } from '@/components/ui/SectionCard';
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
    <main className="console-page mx-auto max-w-3xl space-y-4">
      <PageHeader title="Tạo yêu cầu lấy hàng" icon={PackagePlus} />
      {token ? (
        <PickupCreateForm key={token} rawIds={rawIds} token={token} onSignedOut={signOut} />
      ) : (
        <SectionCard ariaLabel="Phiên đăng nhập">
          <div role="alert" data-testid="pickup-signed-out">
            <EmptyState
              variant="plain"
              kind="forbidden"
              title="Bạn cần đăng nhập lại"
              description="Phiên đăng nhập đã hết hạn hoặc bạn chưa đăng nhập. Sau khi đăng nhập lại, yêu cầu chưa được xác nhận sẽ được điền lại để gửi lại."
              action={
                <Link className="btn-secondary" href="/">
                  Đăng nhập
                </Link>
              }
            />
          </div>
        </SectionCard>
      )}
    </main>
  );
}

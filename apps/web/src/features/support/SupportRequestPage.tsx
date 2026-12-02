'use client';

import React from 'react';
import { useAuth } from '@/context/AuthContext';
import { SignedOutNotice } from './SignedOutNotice';
import { SupportRequestDetail } from './SupportRequestDetail';

/** `/support/{id}` (SCR-SUP-03, read-only in this slice). */
export function SupportRequestPage({ id }: { id: string }) {
  const { token, isHydrating, logout } = useAuth();
  if (isHydrating) return null;
  return (
    <div className="flex flex-col gap-4">
      <h1 className="text-lg font-semibold text-[var(--text-primary)]">Yêu cầu hỗ trợ</h1>
      {token ? (
        <SupportRequestDetail id={id} token={token} onSignedOut={logout} />
      ) : (
        <SignedOutNotice action="xem yêu cầu hỗ trợ" />
      )}
    </div>
  );
}

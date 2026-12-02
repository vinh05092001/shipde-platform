'use client';

import React from 'react';
import { SignInPanel } from '@/components/notifications/StatePanels';
import { useAuth } from '@/context/AuthContext';
import { ClaimPolicyList } from '@/features/claim-policies/ClaimPolicyList';

export default function ClaimPoliciesPage() {
  const { token, isHydrating, logout } = useAuth();
  if (isHydrating) return null;
  return (
    <main className="mx-auto max-w-6xl space-y-6 px-4 py-8 sm:px-6">
      <header>
        <h1 className="text-2xl font-bold">Chính sách khiếu nại</h1>
        <p className="mt-1 text-sm text-(--text-secondary)">
          Các phiên bản hạn khiếu nại theo hãng và loại khiếu nại. Bản nháp chưa được duyệt nên
          không dùng để tính hạn.
        </p>
      </header>
      {token ? (
        <ClaimPolicyList key={token} token={token} onSessionInvalid={logout} />
      ) : (
        <SignInPanel />
      )}
    </main>
  );
}

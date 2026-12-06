'use client';

import Link from 'next/link';
import { LoadingPanel, SignInPanel } from '@/components/notifications/StatePanels';
import { useAuth } from '@/context/AuthContext';
import { ScopedEvidenceList } from '../return-evidence/ScopedEvidenceList';

export function StatementEvidencePage({ statementId }: { statementId: string }) {
  const { token, isHydrating, logout } = useAuth();
  return (
    <main className="mx-auto max-w-4xl space-y-5 px-4 py-8 sm:px-6">
      <header className="space-y-2">
        <Link href="/search" className="text-sm font-medium underline underline-offset-4">
          Về tìm kiếm
        </Link>
        <h1 className="text-2xl font-bold">Tệp đính kèm bảng kê</h1>
      </header>
      {isHydrating ? (
        <LoadingPanel label="Đang tải phiên làm việc" />
      ) : token ? (
        <ScopedEvidenceList
          key={`${token}:${statementId}`}
          entityType="STATEMENT"
          entityId={statementId}
          token={token}
          logout={logout}
        />
      ) : (
        <SignInPanel />
      )}
    </main>
  );
}

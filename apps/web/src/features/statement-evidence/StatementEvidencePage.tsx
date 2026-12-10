'use client';

import Link from 'next/link';
import { ArrowLeft, FileSpreadsheet } from 'lucide-react';
import { LoadingPanel, SignInPanel } from '@/components/notifications/StatePanels';
import { PageHeader } from '@/components/ui/PageHeader';
import { useAuth } from '@/context/AuthContext';
import { ScopedEvidenceList } from '../return-evidence/ScopedEvidenceList';

export function StatementEvidencePage({ statementId }: { statementId: string }) {
  const { token, isHydrating, logout } = useAuth();
  return (
    <main className="console-page console-stack px-4! md:px-6!">
      <PageHeader
        icon={FileSpreadsheet}
        title="Tệp đính kèm bảng kê"
        description="Xem và bổ sung chứng từ đối soát cho bảng kê này."
        secondaryActions={
          <Link href="/search" className="btn-secondary">
            <ArrowLeft aria-hidden="true" size={16} />
            Về tìm kiếm
          </Link>
        }
      />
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

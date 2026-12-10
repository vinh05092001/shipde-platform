'use client';

import React, { useCallback, useState } from 'react';
import { FileSpreadsheet } from 'lucide-react';
import { PageHeader } from '@/components/ui/PageHeader';
import { RatesTabs } from '@/components/rates/RatesTabs';
import { CorrelationId, SignInPanel } from '@/components/notifications/StatePanels';
import { useAuth } from '@/context/AuthContext';
import { RateVersionTab } from '@/features/rate-versions/RateVersionTab';

export default function RateVersionsPage() {
  const { token, isHydrating, logout } = useAuth();
  // The tab unmounts once logout drops the token, so the 401 correlation id lives here.
  const [sessionCorrelation, setSessionCorrelation] = useState<string | null>(null);
  const onSessionInvalid = useCallback(
    (correlationId: string) => {
      setSessionCorrelation(correlationId);
      logout();
    },
    [logout]
  );
  if (isHydrating) return null;
  return (
    <main className="console-page console-stack">
      <PageHeader
        title="Biểu giá"
        icon={FileSpreadsheet}
        description="Phiên bản biểu giá cước theo tài khoản hãng và dịch vụ. Một phiên bản chỉ được duyệt bởi người không soạn và không gửi duyệt nó; chỉ phiên bản đã duyệt mới dùng để kết luận cước hãng thu sai."
      />
      <RatesTabs current="versions" />
      {token ? (
        <RateVersionTab key={token} token={token} onSessionInvalid={onSessionInvalid} />
      ) : (
        <div className="space-y-2" data-testid="signed-out">
          <SignInPanel />
          <CorrelationId disclosure value={sessionCorrelation} />
        </div>
      )}
    </main>
  );
}

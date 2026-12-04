'use client';

import React, { useCallback } from 'react';
import { AlertTriangle } from 'lucide-react';
import { CorrelationId, SignInPanel } from '@/components/notifications/StatePanels';
import { useAuth } from '@/context/AuthContext';
import { RawImportsScreen } from '@/features/raw-imports/RawImportsScreen';
import type { RawImportApiError } from '@/features/raw-imports/raw-imports-api';
import { reportSessionEnd, useSessionEnd } from '@/features/raw-imports/session-end';

/** SCR-IMPORT-01 Data sources (FEAT-IMP-01 Slice B1, D19): upload card and held raw files. */
export default function DataSourcesPage() {
  const { token, isHydrating, logout } = useAuth();
  const ended = useSessionEnd(token);
  const onSessionInvalid = useCallback(
    (error: RawImportApiError) => {
      if (token) reportSessionEnd(token, error.correlationId, logout);
    },
    [token, logout]
  );
  if (isHydrating) return null;
  return (
    <main className="mx-auto max-w-6xl space-y-6 px-4 py-8 sm:px-6">
      <div>
        <h1 className="text-2xl font-bold">Nguồn dữ liệu đối soát</h1>
        <p className="mt-1 text-sm text-(--text-secondary)">
          Bảng kê của hãng vận chuyển và sao kê ngân hàng được giữ nguyên bản làm bằng chứng gốc cho
          mọi bước đối soát sau.
        </p>
      </div>
      {ended?.stale ? (
        <section
          role="alert"
          data-testid="state-stale-session"
          className="modern-card space-y-3 p-6"
        >
          <h2 className="flex items-center gap-2 font-semibold">
            <AlertTriangle aria-hidden="true" className="h-5 w-5 text-(--status-warn-text)" />
            Phiên đăng nhập đã thay đổi
          </h2>
          <p className="text-sm text-(--text-secondary)">
            Tab này đang dùng phiên cũ; một tab khác đã đăng nhập lại.
          </p>
          <CorrelationId value={ended.correlationId} />
          <button type="button" className="btn-secondary" onClick={() => window.location.reload()}>
            Tải lại trang
          </button>
        </section>
      ) : token ? (
        <RawImportsScreen key={token} token={token} onSessionInvalid={onSessionInvalid} />
      ) : (
        <div className="space-y-2" data-testid="signed-out">
          <SignInPanel />
          <CorrelationId value={ended?.correlationId ?? null} />
        </div>
      )}
    </main>
  );
}

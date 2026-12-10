'use client';

import { PermissionGate } from '@/components/shell/PermissionGate';
import React, { useCallback, useEffect } from 'react';
import { TriangleAlert } from 'lucide-react';
import { CorrelationId, SignInPanel } from '@/components/notifications/StatePanels';
import { PageHeader } from '@/components/ui/PageHeader';
import { useAuth } from '@/context/AuthContext';
import { ExceptionWorkbox } from '@/features/exceptions/ExceptionWorkbox';
import {
  forgetOtherSessionEnd,
  reportSessionEnd,
  useSessionEnd,
  type Lookup,
} from '@/features/exceptions/session-end';

/** SCR-EXC-01 exception workbox (FEAT-EXC-02 Slice B, redesigned in Slice B4). */
export default function ExceptionsPage() {
  return (
    <PermissionGate title="Hộp việc ngoại lệ giao hàng">
      <ExceptionsPageContent />
    </PermissionGate>
  );
}

function ExceptionsPageContent() {
  const { token, isHydrating, logout } = useAuth();
  // Kept in module memory: signing out makes AppShell remount this page, which would reset any
  // page state and lose the 401's correlation id (D10).
  const ended = useSessionEnd(token);
  useEffect(() => forgetOtherSessionEnd(token), [token]);
  const onSessionInvalid = useCallback(
    (used: string, report: Lookup) => reportSessionEnd(used, report, logout),
    [logout]
  );
  if (isHydrating) return null;
  return (
    <main className="console-page console-stack min-w-0">
      <PageHeader
        icon={TriangleAlert}
        title="Hộp việc ngoại lệ giao hàng"
        description="Đơn giao gặp sự cố cần xử lý. Hạn gần nhất ở trên cùng."
      />
      {ended?.stale ? (
        <section role="alert" data-testid="state-stale" className="modern-card space-y-3 p-6">
          <h2 className="font-semibold">Phiên đăng nhập trong tab này đã thay đổi</h2>
          <p className="text-sm text-(--text-secondary)">
            Một tab khác đã đăng nhập lại. Tải lại trang để dùng phiên mới.
          </p>
          <CorrelationId value={ended.correlationId} />
          <button type="button" className="btn-secondary" onClick={() => window.location.reload()}>
            Tải lại trang
          </button>
        </section>
      ) : token ? (
        <ExceptionWorkbox key={token} token={token} onSessionInvalid={onSessionInvalid} />
      ) : (
        <div className="space-y-2" data-testid="signed-out">
          {/* logout() already ran when the 401 arrived; calling it again here could sign out a
              newer session another tab stored since. */}
          <SignInPanel />
          <CorrelationId value={ended?.correlationId ?? null} />
        </div>
      )}
    </main>
  );
}

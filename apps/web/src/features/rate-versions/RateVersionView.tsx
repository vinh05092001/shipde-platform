'use client';

import React from 'react';
import {
  CorrelationId,
  ErrorPanel,
  ForbiddenPanel,
  LoadingPanel,
} from '@/components/notifications/StatePanels';
import { useAuth } from '@/context/AuthContext';
import type { SessionOwner } from '@/features/claim-policies/session-request';
import { RateVersionDetail } from './RateVersionDetail';
import { useRateVersion } from './useRateVersion';

/** One opened version with every D10 state and the D11 outcome banner. Mount with `key={id}`. */
export function RateVersionView({
  owner,
  id,
  onSessionInvalid,
}: {
  owner: SessionOwner | null;
  id: string;
  onSessionInvalid: (correlationId: string) => void;
}) {
  const { user } = useAuth();
  const { retry, loading, version, error, access, busy, outcome, review } = useRateVersion(
    owner,
    id,
    onSessionInvalid
  );

  if (error?.kind === 'forbidden')
    return (
      <ForbiddenPanel
        message={error.message}
        correlationId={error.correlationId}
        links={[{ href: '/', label: 'Về bảng điều khiển' }]}
      />
    );

  let body: React.ReactNode;
  if (loading) body = <LoadingPanel label="Đang tải phiên bản biểu giá" />;
  else if (error?.kind === 'replaced')
    body = (
      <section
        role="alert"
        data-testid="state-session-replaced"
        className="modern-card space-y-3 p-6"
      >
        <h2 className="font-semibold">Phiên này đã được thay bằng một lần đăng nhập khác</h2>
        <p className="text-sm text-(--text-secondary)">Tải lại trang để tiếp tục.</p>
        <CorrelationId value={error.correlationId} />
      </section>
    );
  else if (error?.kind === 'missing')
    body = (
      <section data-testid="state-not-found" className="modern-card space-y-3 p-6">
        <h2 className="font-semibold">Không tìm thấy phiên bản biểu giá</h2>
        <p className="text-sm text-(--text-secondary)">{error.message}</p>
        <CorrelationId value={error.correlationId} />
      </section>
    );
  else if (error)
    body = <ErrorPanel title="Không tải được phiên bản biểu giá" error={error} onRetry={retry} />;
  else if (version)
    body = (
      <RateVersionDetail
        version={version}
        access={access}
        userId={user?.id ?? null}
        busy={busy}
        onReview={review}
      />
    );

  return (
    <div className="space-y-4">
      {outcome && (
        <section
          role={outcome.kind === 'done' ? 'status' : 'alert'}
          data-testid={`review-${outcome.kind}`}
          className="modern-card space-y-1 p-4 text-sm"
        >
          <p>{outcome.message}</p>
          <CorrelationId value={outcome.correlationId} />
        </section>
      )}
      {busy && (
        <p role="status" className="text-sm text-(--text-secondary)">
          Đang gửi thao tác…
        </p>
      )}
      {body}
    </div>
  );
}

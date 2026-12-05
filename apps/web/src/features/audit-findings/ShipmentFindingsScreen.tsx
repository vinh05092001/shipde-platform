'use client';

import React, { useCallback, useEffect } from 'react';
import Link from 'next/link';
import { AlertTriangle, Lock, RefreshCw } from 'lucide-react';
import { CorrelationId } from '@/components/notifications/StatePanels';
import { useAuth } from '@/context/AuthContext';
import { CARRIER_LABEL } from '@/features/tracking/labels';
import {
  holdSessionEnd,
  noteAuthToken,
  reportSessionEnd,
  type TrackingSession,
  useSessionEnd,
} from '@/features/tracking/session-end';
import { FindingCard } from './FindingCard';
import { type FindingsError, type FindingsRead, storedSessionToken } from './findings-api';
import { useShipmentFindings } from './useShipmentFindings';

type Kind = Exclude<FindingsError['kind'], 'session'>;

const FAILURE_TEXT: Record<Kind, [string, string]> = {
  session_changed: [
    'Phiên đăng nhập đã thay đổi ở tab khác',
    'Phát hiện của phiên trước đã được ẩn. Tải lại trang để xem bằng phiên hiện tại.',
  ],
  forbidden: [
    'Bạn không có quyền xem phát hiện đối soát (403)',
    'Cần quyền chạy và xem kết quả đối soát (reconciliation:run_review_audit). Liên hệ chủ cửa hàng để được cấp quyền.',
  ],
  not_found: [
    'Không tìm thấy vận đơn',
    'Vận đơn không tồn tại, không thuộc cửa hàng hiện tại hoặc nằm ngoài chi nhánh, kho bạn được xem.',
  ],
  unavailable: [
    'Không tải được phát hiện đối soát',
    'Máy chủ chưa trả lời được hoặc trả về dữ liệu không hợp lệ. Dữ liệu đối soát không thay đổi.',
  ],
};

function Failure({ error, onRetry }: { error: FindingsError; onRetry: () => void }) {
  if (error.kind === 'session') return null;
  const [title, detail] = FAILURE_TEXT[error.kind];
  const locked = error.kind === 'forbidden' || error.kind === 'not_found';
  return (
    <section
      role="alert"
      data-testid={`findings-${error.kind}`}
      className="modern-card space-y-3 p-6"
    >
      <h2 className="flex items-center gap-2 font-semibold">
        {locked ? (
          <Lock aria-hidden="true" className="h-5 w-5 text-(--status-warn-text)" />
        ) : (
          <AlertTriangle aria-hidden="true" className="h-5 w-5 text-(--status-risk-text)" />
        )}
        {title}
      </h2>
      <p className="text-sm text-(--text-secondary)">{detail}</p>
      <CorrelationId value={error.correlationId} />
      {error.kind === 'session_changed' ? (
        <button type="button" className="btn-secondary" onClick={() => window.location.reload()}>
          Tải lại trang
        </button>
      ) : error.kind === 'unavailable' ? (
        <button type="button" className="btn-secondary" onClick={onRetry}>
          Thử lại
        </button>
      ) : null}
    </section>
  );
}

function Loaded({ read }: { read: FindingsRead }) {
  const { findings: data } = read;
  return (
    <section aria-labelledby="findings-heading" className="modern-card space-y-4 p-5">
      <div className="space-y-1">
        <h2 id="findings-heading" className="text-base font-semibold text-(--text-primary)">
          {CARRIER_LABEL[data.carrier_code]} ·{' '}
          <span data-testid="findings-code" className="font-mono break-all">
            {data.tracking_code}
          </span>
        </h2>
        <p className="text-xs text-(--text-muted)">
          Mã đơn hàng: <code className="font-mono break-all">{data.order_code}</code>
        </p>
        <p data-testid="findings-count" className="text-sm text-(--text-secondary)">
          {data.finding_count} phát hiện
        </p>
      </div>
      {data.findings_truncated && (
        <p
          data-testid="findings-truncated"
          role="note"
          className="text-sm text-(--status-warn-text)"
        >
          Đang hiển thị {data.findings.length} phát hiện cũ nhất trên tổng {data.finding_count}.
        </p>
      )}
      {data.findings.length === 0 ? (
        <p data-testid="findings-empty" className="text-sm text-(--text-secondary)">
          Chưa có phát hiện đối soát nào cho vận đơn này.
        </p>
      ) : (
        <ol data-testid="findings-list" className="space-y-3">
          {data.findings.map((finding) => (
            <FindingCard key={finding.finding_id} finding={finding} />
          ))}
        </ol>
      )}
      <CorrelationId value={read.correlationId} />
    </section>
  );
}

function FindingsBody({
  token,
  shipmentId,
  onSessionInvalid,
}: {
  token: string;
  shipmentId: string;
  onSessionInvalid: (correlationId: string | null, session: TrackingSession) => boolean;
}) {
  const { pending, read, error, refresh } = useShipmentFindings(
    token,
    shipmentId,
    onSessionInvalid
  );
  let body: React.ReactNode;
  if (error) body = <Failure error={error} onRetry={refresh} />;
  else if (read) body = <Loaded read={read} />;
  else
    body = (
      <div role="status" data-testid="findings-loading" className="modern-card space-y-3 p-5">
        <span className="sr-only">Đang tải phát hiện đối soát…</span>
        {[0, 1, 2].map((row) => (
          <div
            key={row}
            aria-hidden="true"
            className="h-16 animate-pulse rounded-lg bg-(--bg-subtle)"
          />
        ))}
      </div>
    );
  return (
    <>
      {read && !error && (
        <button
          type="button"
          className="btn-secondary"
          disabled={pending}
          onClick={refresh}
          data-testid="findings-refresh"
        >
          <RefreshCw aria-hidden="true" className="h-4 w-4" />
          {pending ? 'Đang làm mới…' : 'Làm mới'}
        </button>
      )}
      {body}
    </>
  );
}

/** FEAT-AUD-07 Slice B: one waybill's audit findings, read from listShipmentFindings (D7). */
export function ShipmentFindingsScreen({ shipmentId }: { shipmentId: string }) {
  const { token, isHydrating, logout } = useAuth();
  // As SCR-TRACK-01: logout remounts the screen, so the 401 record lives in session-end.ts.
  const ended = useSessionEnd();
  useEffect(holdSessionEnd, []);
  useEffect(() => {
    if (!isHydrating) noteAuthToken(token);
  }, [isHydrating, token]);
  const onSessionInvalid = useCallback(
    (correlationId: string | null, session: TrackingSession) =>
      reportSessionEnd(session, correlationId, logout),
    [logout]
  );
  // Only the session that got the 401 (or none) is signed out; a newer stored one is kept.
  const onSignIn = useCallback(
    (event: React.MouseEvent<HTMLAnchorElement>) => {
      const stored = storedSessionToken();
      if (stored === null || stored === ended?.token) {
        logout();
        return;
      }
      event.preventDefault();
      window.location.assign('/');
    },
    [ended, logout]
  );
  if (isHydrating) return null;
  return (
    <main className="mx-auto max-w-5xl space-y-4 px-4 py-8 sm:px-6">
      <header>
        <h1 className="text-2xl font-bold">Phát hiện đối soát của vận đơn</h1>
        <p className="mt-1 text-sm text-(--text-secondary)">
          Mọi phát hiện ghi nhận cho vận đơn, cũ nhất trước, kèm quy tắc và số liệu giải thích.
        </p>
      </header>
      {token ? (
        <FindingsBody
          key={`${token}:${shipmentId}`}
          token={token}
          shipmentId={shipmentId}
          onSessionInvalid={onSessionInvalid}
        />
      ) : (
        <section role="alert" data-testid="findings-session" className="modern-card space-y-3 p-6">
          <h2 className="flex items-center gap-2 font-semibold">
            <Lock aria-hidden="true" className="h-5 w-5 text-(--status-warn-text)" />
            Phiên đăng nhập không còn hiệu lực
          </h2>
          <p className="text-sm text-(--text-secondary)">
            Phát hiện đối soát đã được ẩn. Hãy đăng nhập lại để xem tiếp.
          </p>
          <CorrelationId value={ended?.correlationId ?? null} />
          <Link href="/" className="btn-primary" onClick={onSignIn}>
            Đăng nhập lại
          </Link>
        </section>
      )}
    </main>
  );
}

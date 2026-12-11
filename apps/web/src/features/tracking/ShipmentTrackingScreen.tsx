'use client';

import React, { useCallback, useEffect } from 'react';
import Link from 'next/link';
import { AlertTriangle, Lock, RefreshCw } from 'lucide-react';
import type { ShipmentTracking } from '@shipde/contracts';
import { CorrelationId } from '@/components/notifications/StatePanels';
import { useAuth } from '@/context/AuthContext';
import {
  ageText,
  CARRIER_LABEL,
  formatTime,
  FRESHNESS_BADGE,
  freshnessNote,
  STATUS_LABEL,
} from './labels';
import {
  holdSessionEnd,
  noteAuthToken,
  reportSessionEnd,
  useSessionEnd,
  type TrackingSession,
} from './session-end';
import { storedSessionToken, type TrackingError, type TrackingRead } from './tracking-api';
import { TrackingTimeline } from './TrackingTimeline';
import { useShipmentTracking } from './useShipmentTracking';
import { OpenClaimAction } from '@/features/claim-deadlines/OpenClaimAction';
import { ShareTrackingLinkAction } from '../recipient-tracking/ShareTrackingLinkAction';

function SignIn({
  correlationId,
  onSignIn,
}: {
  correlationId: string | null;
  onSignIn: (event: React.MouseEvent<HTMLAnchorElement>) => void;
}) {
  return (
    <section role="alert" data-testid="tracking-session" className="modern-card space-y-3 p-6">
      <h2 className="flex items-center gap-2 font-semibold">
        <Lock aria-hidden="true" className="h-5 w-5 text-(--status-warn-text)" />
        Phiên đăng nhập không còn hiệu lực
      </h2>
      <p className="text-sm text-(--text-secondary)">
        Hành trình vận đơn đã được ẩn. Hãy đăng nhập lại để xem tiếp.
      </p>
      <CorrelationId value={correlationId} />
      <Link href="/" className="btn-primary" onClick={onSignIn}>
        Đăng nhập lại
      </Link>
    </section>
  );
}

const FAILURE_TEXT: Record<Exclude<TrackingError['kind'], 'session'>, [string, string]> = {
  session_changed: [
    'Phiên đăng nhập đã thay đổi ở tab khác',
    'Hành trình của phiên trước đã được ẩn. Tải lại trang để xem bằng phiên hiện tại.',
  ],
  forbidden: [
    'Bạn không có quyền xem hành trình vận đơn (403)',
    'Cần quyền theo dõi vận đơn và ngoại lệ (shipment:track_exceptions). Liên hệ chủ cửa hàng để được cấp quyền.',
  ],
  not_found: [
    'Không tìm thấy vận đơn',
    'Vận đơn không tồn tại, không thuộc cửa hàng hiện tại hoặc nằm ngoài chi nhánh, kho bạn được xem.',
  ],
  unavailable: [
    'Không tải được hành trình vận đơn',
    'Máy chủ chưa trả lời được hoặc trả về dữ liệu không hợp lệ. Dữ liệu vận đơn không thay đổi.',
  ],
};

function Failure({ error, onRetry }: { error: TrackingError; onRetry: () => void }) {
  if (error.kind === 'session') return null;
  const [title, detail] = FAILURE_TEXT[error.kind];
  const locked = error.kind === 'forbidden' || error.kind === 'not_found';
  return (
    <section
      role="alert"
      data-testid={`tracking-${error.kind}`}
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

function Summary({ tracking, evaluatedAt }: { tracking: ShipmentTracking; evaluatedAt: string }) {
  const badge = FRESHNESS_BADGE[tracking.freshness.state];
  const last = tracking.freshness.last_received_at;
  return (
    <dl data-testid="tracking-summary" className="grid gap-4 sm:grid-cols-3">
      <div>
        <dt className="text-xs text-(--text-muted)">Trạng thái hiện tại</dt>
        <dd data-testid="tracking-current" className="text-lg font-semibold text-(--text-primary)">
          {STATUS_LABEL[tracking.current_status]}
        </dd>
        <dd className="text-xs text-(--text-secondary)">
          {tracking.current_status_at
            ? `Theo sự kiện xảy ra lúc ${formatTime(tracking.current_status_at)}`
            : 'Theo trạng thái lưu trên vận đơn'}
        </dd>
        {tracking.recorded_status !== tracking.current_status && (
          <dd data-testid="tracking-recorded" className="text-xs text-(--status-warn-text)">
            Trạng thái lưu trên vận đơn: {STATUS_LABEL[tracking.recorded_status]}
          </dd>
        )}
      </div>
      <div>
        <dt className="text-xs text-(--text-muted)">Độ mới thông tin</dt>
        <dd>
          <span
            data-testid="tracking-freshness"
            className={`${badge.className} rounded px-2 py-0.5`}
          >
            {badge.label}
          </span>
        </dd>
        <dd className="mt-1 text-xs text-(--text-secondary)">{freshnessNote(tracking)}</dd>
      </div>
      <div>
        <dt className="text-xs text-(--text-muted)">Tin gần nhất từ hãng</dt>
        <dd data-testid="tracking-last-received" className="text-sm tabular-nums">
          {last ? `${formatTime(last)} · ${ageText(last, evaluatedAt)}` : 'Chưa nhận'}
        </dd>
        <dd className="text-xs text-(--text-muted)">
          Kiểm tra lúc <span className="tabular-nums">{formatTime(evaluatedAt)}</span> (giờ Việt
          Nam)
        </dd>
      </div>
    </dl>
  );
}

function Loaded({ read }: { read: TrackingRead }) {
  const { tracking } = read;
  return (
    <section aria-labelledby="tracking-heading" className="modern-card space-y-5 p-5">
      <div className="space-y-1">
        <h2 id="tracking-heading" className="text-base font-semibold text-(--text-primary)">
          {CARRIER_LABEL[tracking.carrier_code]} ·{' '}
          <span data-testid="tracking-code" className="font-mono break-all">
            {tracking.tracking_code}
          </span>
        </h2>
        <details className="text-xs text-(--text-muted)">
          <summary className="cursor-pointer">Chi tiết kỹ thuật</summary>
          <p>
            Mã đơn hàng: <code className="font-mono break-all">{tracking.order_id}</code>
          </p>
        </details>
      </div>
      <Summary tracking={tracking} evaluatedAt={read.evaluatedAt} />
      <div className="space-y-2 border-t border-(--border-subtle) pt-4">
        <h3 className="text-sm font-semibold">Lịch sử hành trình</h3>
        <TrackingTimeline tracking={tracking} />
      </div>
      <CorrelationId value={read.correlationId} />
    </section>
  );
}

function TrackingBody({
  token,
  shipmentId,
  onSessionInvalid,
}: {
  token: string;
  shipmentId: string;
  onSessionInvalid: (correlationId: string | null, session: TrackingSession) => boolean;
}) {
  const { pending, read, error, refresh } = useShipmentTracking(
    token,
    shipmentId,
    onSessionInvalid
  );
  let body: React.ReactNode;
  if (error) body = <Failure error={error} onRetry={refresh} />;
  else if (read) body = <Loaded read={read} />;
  else
    body = (
      <div role="status" data-testid="tracking-loading" className="modern-card space-y-3 p-5">
        <span className="sr-only">Đang tải hành trình vận đơn…</span>
        {[0, 1, 2].map((row) => (
          <div
            key={row}
            aria-hidden="true"
            className="h-12 animate-pulse rounded-lg bg-(--bg-subtle)"
          />
        ))}
      </div>
    );
  return (
    <>
      {read && !error && (
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            className="btn-secondary"
            disabled={pending}
            onClick={refresh}
            data-testid="tracking-refresh"
          >
            <RefreshCw aria-hidden="true" className="h-4 w-4" />
            {pending ? 'Đang làm mới…' : 'Làm mới'}
          </button>
          <OpenClaimAction
            token={token}
            shipmentId={read.tracking.shipment_id}
            carrierCode={read.tracking.carrier_code}
            trackingStatus={read.tracking.current_status}
            onSessionInvalid={onSessionInvalid}
            disabled={pending}
          />
          <ShareTrackingLinkAction
            token={token}
            shipmentId={read.tracking.shipment_id}
            carrierCode={read.tracking.carrier_code}
            trackingCode={read.tracking.tracking_code}
            onSessionInvalid={onSessionInvalid}
            disabled={pending}
          />
        </div>
      )}
      {body}
    </>
  );
}

/** SCR-TRACK-01 "Hành trình" for one shipment (FEAT-TRK-04 Slice B), read from getTracking. */
export function ShipmentTrackingScreen({ shipmentId }: { shipmentId: string }) {
  const { token, isHydrating, logout } = useAuth();
  // Logout makes AppShell remount this screen, so the 401 correlation id and the token that got
  // the 401 live in module memory (session-end.ts), bound to that sign-in.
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
  // Another tab may have signed in since the 401: only the session that got the 401 (or none) is
  // signed out; a newer stored session is kept and the page reloads to pick it up.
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
        <h1 className="text-2xl font-bold">Hành trình vận đơn</h1>
        <p className="mt-1 text-sm text-(--text-secondary)">
          Sự kiện từ hãng vận chuyển, mới nhất trước, cùng trạng thái hiện tại và độ mới của thông
          tin.
        </p>
      </header>
      {token ? (
        <TrackingBody
          key={`${token}:${shipmentId}`}
          token={token}
          shipmentId={shipmentId}
          onSessionInvalid={onSessionInvalid}
        />
      ) : (
        <SignIn correlationId={ended?.correlationId ?? null} onSignIn={onSignIn} />
      )}
    </main>
  );
}

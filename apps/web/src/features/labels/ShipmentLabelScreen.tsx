'use client';

import React, { useCallback, useEffect } from 'react';
import Link from 'next/link';
import { AlertTriangle, FileX, Lock, Printer, RefreshCw } from 'lucide-react';
import { CorrelationId } from '@/components/notifications/StatePanels';
import { useAuth } from '@/context/AuthContext';
import {
  holdSessionEnd,
  noteAuthToken,
  reportSessionEnd,
  useSessionEnd,
  type TrackingSession,
} from '../tracking/session-end';
import { storedSessionToken } from '../tracking/tracking-api';
import type { LabelError, NoLabelReason } from './label-api';
import { LabelSheet } from './LabelSheet';
import { type OnSessionInvalid, useShipmentLabel } from './useShipmentLabel';

/** D9.5: only the label sheet prints, on 100 mm × 150 mm (4×6 inch thermal) paper. */
const PRINT_CSS = `@media print {
  @page { size: 100mm 150mm; margin: 0; }
  body * { visibility: hidden !important; }
  [data-print-label], [data-print-label] * { visibility: visible !important; }
  [data-print-label] { position: fixed; inset: 0; max-width: none; border: 0; }
}`;

const NO_LABEL_TEXT: Record<NoLabelReason, string> = {
  NOT_CREATED: 'Vận đơn chưa được tạo với hãng vận chuyển nên chưa có nhãn.',
  CANCELLED: 'Vận đơn đã huỷ. Nhãn cũ không còn dùng được, không dán lên kiện hàng.',
  CARRIER_SWITCHED:
    'Vận đơn đã chuyển sang hãng khác. Nhãn cũ không còn dùng được, không dán lên kiện hàng.',
  MISSING_SENDER: 'Vận đơn chưa gắn kho lấy hàng nên nhãn không có người gửi.',
  UNKNOWN: 'Vận đơn này hiện không có nhãn để in.',
};

const FAILURE_TEXT: Record<
  Exclude<LabelError['kind'], 'session' | 'no_label'>,
  [string, string]
> = {
  session_changed: [
    'Phiên đăng nhập đã thay đổi ở tab khác',
    'Nhãn của phiên trước đã được ẩn. Tải lại trang để xem bằng phiên hiện tại.',
  ],
  forbidden: [
    'Bạn không có quyền in nhãn vận đơn (403)',
    'Cần quyền in nhãn và bàn giao (shipment:print_handover). Liên hệ chủ cửa hàng để được cấp quyền.',
  ],
  not_found: [
    'Không tìm thấy vận đơn',
    'Vận đơn không tồn tại, không thuộc cửa hàng hiện tại hoặc nằm ngoài chi nhánh, kho bạn được xem.',
  ],
  unavailable: [
    'Không tải được nhãn vận đơn',
    'Máy chủ chưa trả lời được hoặc trả về dữ liệu không hợp lệ. Chưa có gì được in.',
  ],
};

function Panel({
  testId,
  icon,
  title,
  detail,
  correlationId,
  children,
}: {
  testId: string;
  icon: React.ReactNode;
  title: string;
  detail: string;
  correlationId: string | null;
  children?: React.ReactNode;
}) {
  return (
    <section role="alert" data-testid={testId} className="modern-card space-y-3 p-6">
      <h2 className="flex items-center gap-2 font-semibold">
        {icon}
        {title}
      </h2>
      <p className="text-sm text-(--text-secondary)">{detail}</p>
      <CorrelationId value={correlationId} />
      {children}
    </section>
  );
}

const lock = <Lock aria-hidden="true" className="h-5 w-5 text-(--status-warn-text)" />;

function Failure({ error, onRetry }: { error: LabelError; onRetry: () => void }) {
  if (error.kind === 'session') return null;
  if (error.kind === 'no_label')
    return (
      <Panel
        testId="label-none"
        icon={<FileX aria-hidden="true" className="h-5 w-5 text-(--status-warn-text)" />}
        title="Không có nhãn để in"
        detail={NO_LABEL_TEXT[error.reason]}
        correlationId={error.correlationId}
      />
    );
  const [title, detail] = FAILURE_TEXT[error.kind];
  const retry = error.kind === 'unavailable';
  return (
    <Panel
      testId={`label-${error.kind}`}
      icon={
        retry ? (
          <AlertTriangle aria-hidden="true" className="h-5 w-5 text-(--status-risk-text)" />
        ) : (
          lock
        )
      }
      title={title}
      detail={detail}
      correlationId={error.correlationId}
    >
      {error.kind === 'session_changed' ? (
        <button type="button" className="btn-secondary" onClick={() => window.location.reload()}>
          Tải lại trang
        </button>
      ) : retry ? (
        <button type="button" className="btn-secondary" onClick={onRetry}>
          Thử lại
        </button>
      ) : null}
    </Panel>
  );
}

function LabelBody({
  token,
  shipmentId,
  onSessionInvalid,
}: {
  token: string;
  shipmentId: string;
  onSessionInvalid: OnSessionInvalid;
}) {
  const { pending, read, error, reload } = useShipmentLabel(token, shipmentId, onSessionInvalid);
  if (error) return <Failure error={error} onRetry={reload} />;
  if (!read)
    return (
      <div role="status" data-testid="label-loading" className="modern-card space-y-3 p-5">
        <span className="sr-only">Đang tải nhãn vận đơn…</span>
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
    <section aria-label="Nhãn sẵn sàng in" className="modern-card space-y-4 p-5">
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          className="btn-primary"
          disabled={pending}
          onClick={() => window.print()}
          data-testid="label-print"
        >
          <Printer aria-hidden="true" className="h-4 w-4" />
          In nhãn
        </button>
        <button
          type="button"
          className="btn-secondary"
          disabled={pending}
          onClick={reload}
          data-testid="label-reload"
        >
          <RefreshCw aria-hidden="true" className="h-4 w-4" />
          {pending ? 'Đang tải lại…' : 'Tải lại'}
        </button>
      </div>
      <p className="text-xs text-(--text-secondary)">
        Hộp thoại in của trình duyệt quyết định việc in; Ship Dễ chưa ghi nhận lượt in ở màn hình
        này.
      </p>
      <LabelSheet label={read.label} />
      <CorrelationId value={read.correlationId} />
    </section>
  );
}

/** SCR-LABEL-01 "In nhãn" for one shipment (FEAT-LBL-01 Slice B, D9), read from getShipmentLabel. */
export function ShipmentLabelScreen({ shipmentId }: { shipmentId: string }) {
  const { token, isHydrating, logout } = useAuth();
  // The 401 lookup code survives AppShell remounting this screen on logout (session-end.ts).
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
  // Sign out only the session that got the 401 (or none); a newer stored session is kept.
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
    <main className="mx-auto max-w-3xl space-y-4 px-4 py-8 sm:px-6">
      <style>{PRINT_CSS}</style>
      <header>
        <h1 className="text-2xl font-bold">In nhãn vận đơn</h1>
        <p className="mt-1 text-sm text-(--text-secondary)">
          Nhãn do Ship Dễ dựng từ dữ liệu vận đơn đã lưu: hãng, mã vận đơn, người gửi, người nhận và
          tiền thu hộ.
        </p>
      </header>
      {token ? (
        <LabelBody
          key={`${token}:${shipmentId}`}
          token={token}
          shipmentId={shipmentId}
          onSessionInvalid={onSessionInvalid}
        />
      ) : (
        <Panel
          testId="label-session"
          icon={lock}
          title="Phiên đăng nhập không còn hiệu lực"
          detail="Nhãn vận đơn đã được ẩn. Hãy đăng nhập lại để xem và in tiếp."
          correlationId={ended?.correlationId ?? null}
        >
          <Link href="/" className="btn-primary" onClick={onSignIn}>
            Đăng nhập lại
          </Link>
        </Panel>
      )}
    </main>
  );
}

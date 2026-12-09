'use client';

import Link from 'next/link';
import { useState } from 'react';
import {
  CorrelationId,
  ErrorPanel,
  ForbiddenPanel,
  NotFoundPanel,
  RecordGate,
} from '@/components/notifications/StatePanels';
import { SessionScreen, type SessionInvalid } from '@/features/cod-ledger/SessionScreen';
import { beginLedgerSession, isCurrentSession } from '@/features/cod-ledger/session-end';
import { checkShipment } from '@/features/tracking/tracking-api';
import {
  detectShipmentExceptions,
  type ExceptionDetection,
  type ExceptionDetectionCase,
  type ShipmentStatus,
} from './exception-detection-api';

type RunState =
  | { kind: 'idle' }
  | { kind: 'running' }
  | {
      kind: 'ready';
      data: ExceptionDetection;
      evaluatedAt: string;
      correlationId: string | null;
    }
  | { kind: 'forbidden'; correlationId: string | null }
  | { kind: 'not_found'; correlationId: string | null }
  | { kind: 'error'; message: string; correlationId: string | null };

const SHIPMENT_STATUS_LABELS: Record<ShipmentStatus, string> = {
  DRAFT: 'Nháp',
  PICKING: 'Đang lấy hàng (PICKING)',
  IN_TRANSIT: 'Đang trung chuyển (IN_TRANSIT)',
  OUT_FOR_DELIVERY: 'Đang giao hàng',
  DELIVERED: 'Đã giao thành công',
  RETURNING: 'Đang hoàn hàng',
  RETURNED: 'Đã hoàn hàng',
  CANCELLED: 'Đã hủy',
  LOST: 'Thất lạc',
  DAMAGED: 'Hư hỏng',
};

const EXCEPTION_TYPE_LABELS: Record<ExceptionDetectionCase['exception_type'], string> = {
  PICKUP_DELAY: 'Chậm lấy hàng (≥ 24 giờ · hạn cứu +30 giờ)',
  STUCK_IN_TRANSIT: 'Kẹt hành trình trung chuyển (≥ 48 giờ · hạn cứu +96 giờ)',
  DELIVERY_FAIL: 'Giao thất bại',
  STATUS_MISMATCH: 'Sai lệch trạng thái',
};

const CASE_STATUS_LABELS: Record<ExceptionDetectionCase['status'], string> = {
  OPEN: 'Đang mở (OPEN)',
  ASSIGNED: 'Đã phân công',
  CONTACTING: 'Đang liên hệ',
  WAITING_CUSTOMER: 'Chờ khách phản hồi',
  REATTEMPT_REQUESTED: 'Đã yêu cầu giao lại',
  WAITING_REATTEMPT: 'Chờ giao lại',
  RESCUED: 'Đã cứu đơn',
  RETURNING: 'Đang hoàn',
  RETURNED: 'Đã hoàn',
  UNRESOLVED: 'Chưa xử lý được',
};

function ExceptionDetectionWorkspace({
  shipmentId,
  token,
  onSessionInvalid,
}: {
  shipmentId: string;
  token: string;
  onSessionInvalid: SessionInvalid;
}) {
  const [state, setState] = useState<RunState>({ kind: 'idle' });

  const navLinks = [
    { href: `/shipments/${encodeURIComponent(shipmentId)}/tracking`, label: 'Lịch sử vận trình' },
    { href: '/exceptions', label: 'Hộp công việc xử lý ngoại lệ' },
  ];

  async function handleRunDetection() {
    const session = beginLedgerSession(token);
    setState({ kind: 'running' });
    const res = await detectShipmentExceptions(token, shipmentId);
    if (!isCurrentSession(session)) return;
    if (!res.ok) {
      if (res.kind === 'unauthorized') {
        onSessionInvalid(session, res.correlationId);
        return;
      }
      if (res.kind === 'forbidden') {
        setState({ kind: 'forbidden', correlationId: res.correlationId });
        return;
      }
      if (res.kind === 'not_found') {
        setState({ kind: 'not_found', correlationId: res.correlationId });
        return;
      }
      setState({
        kind: 'error',
        message:
          res.kind === 'network'
            ? 'Không thể kết nối máy chủ để chạy rà soát ngoại lệ cho vận đơn.'
            : res.kind === 'validation'
              ? 'Yêu cầu kiểm tra ngoại lệ không hợp lệ.'
              : 'Máy chủ tạm thời không thể chạy kiểm tra ngoại lệ cho vận đơn này.',
        correlationId: res.correlationId,
      });
      return;
    }
    setState({
      kind: 'ready',
      data: res.data,
      evaluatedAt: res.evaluatedAt,
      correlationId: res.correlationId,
    });
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-slate-600">
          Kiểm tra mốc quét mới nhất của hãng vận chuyển cho vận đơn{' '}
          <span className="font-mono text-xs text-slate-900">{shipmentId}</span>. Chạy lặp lại là
          bất biến (idempotent) và tính hạn cứu đơn theo đúng thời điểm hãng quét (
          <span className="font-mono text-xs">occurred_at</span>).
        </p>
        <div className="flex flex-wrap gap-3 text-sm">
          {navLinks.map((link) => (
            <Link
              key={link.href}
              href={link.href}
              className="font-medium text-blue-700 underline-offset-2 hover:underline"
            >
              {link.label}
            </Link>
          ))}
        </div>
      </div>

      {/* Trigger panel */}
      <section
        aria-labelledby="exc01-trigger-heading"
        className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs space-y-4"
      >
        <div className="space-y-1">
          <h2 id="exc01-trigger-heading" className="text-base font-semibold text-slate-900">
            Chạy rà soát ngoại lệ (Chậm lấy hàng &amp; Kẹt trung chuyển)
          </h2>
          <p className="text-xs text-slate-600">
            Quy tắc D2: <span className="font-mono">PICKING ≥ 24h</span> mở{' '}
            <span className="font-mono">PICKUP_DELAY</span> (hạn +30h);{' '}
            <span className="font-mono">IN_TRANSIT ≥ 48h</span> mở{' '}
            <span className="font-mono">STUCK_IN_TRANSIT</span> (hạn +96h). Gửi POST không thân dữ
            liệu.
          </p>
        </div>

        <button
          type="button"
          disabled={state.kind === 'running'}
          onClick={() => void handleRunDetection()}
          className="rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50"
        >
          {state.kind === 'running' ? 'Đang đánh giá vận trình...' : 'Chạy kiểm tra ngoại lệ'}
        </button>
      </section>

      {state.kind === 'forbidden' ? (
        <ForbiddenPanel
          message="Tài khoản chưa được cấp quyền theo dõi ngoại lệ (shipment:track_exceptions) hoặc phiên chưa gắn cửa hàng."
          correlationId={state.correlationId}
          links={navLinks}
        />
      ) : null}

      {state.kind === 'not_found' ? (
        <div
          role="alert"
          className="rounded-xl border border-amber-200 bg-amber-50 p-5 text-sm text-amber-950 space-y-2"
        >
          <p className="font-semibold">
            Không tìm thấy vận đơn trong phạm vi kho/chi nhánh thuộc quyền truy cập của bạn.
          </p>
          {state.correlationId ? <CorrelationId value={state.correlationId} /> : null}
        </div>
      ) : null}

      {state.kind === 'error' ? (
        <ErrorPanel
          title="Không thể chạy rà soát ngoại lệ"
          error={{ message: state.message, correlationId: state.correlationId }}
          onRetry={() => void handleRunDetection()}
        />
      ) : null}

      {state.kind === 'ready' ? (
        <section
          aria-labelledby="exc01-result-heading"
          className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs space-y-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 id="exc01-result-heading" className="text-base font-semibold text-slate-900">
              Kết quả đánh giá ngoại lệ
            </h2>
            <span className="text-xs font-mono text-slate-600">
              Đánh giá lúc: {state.evaluatedAt}
            </span>
          </div>

          <dl className="grid gap-3 sm:grid-cols-3 text-sm">
            <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
              <dt className="text-xs font-medium text-slate-500">Sự kiện cơ sở mới nhất</dt>
              <dd className="mt-1 font-semibold text-slate-900">
                {state.data.basis_status
                  ? SHIPMENT_STATUS_LABELS[state.data.basis_status]
                  : 'Chưa có sự kiện vận trình'}
              </dd>
            </div>
            <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
              <dt className="text-xs font-medium text-slate-500">Thời điểm hãng quét</dt>
              <dd className="mt-1 font-mono text-xs text-slate-900">
                {state.data.basis_occurred_at ?? '—'}
              </dd>
            </div>
            <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
              <dt className="text-xs font-medium text-slate-500">Trạng thái mở hồ sơ</dt>
              <dd className="mt-1 font-semibold text-slate-900">
                {state.data.case === null
                  ? 'Không phát sinh ngoại lệ'
                  : state.data.opened
                    ? 'Vừa mở hồ sơ ngoại lệ mới'
                    : 'Đã có hồ sơ ngoại lệ trước đó (idempotent)'}
              </dd>
            </div>
          </dl>

          {state.data.case ? (
            <div
              role="status"
              className="rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm text-amber-950 space-y-2"
            >
              <p className="font-semibold">
                {EXCEPTION_TYPE_LABELS[state.data.case.exception_type]}
              </p>
              <dl className="grid gap-2 sm:grid-cols-2 text-xs">
                <div>
                  <dt className="text-amber-800">Mã hồ sơ ngoại lệ</dt>
                  <dd className="font-mono font-medium">{state.data.case.id}</dd>
                </div>
                <div>
                  <dt className="text-amber-800">Trạng thái xử lý</dt>
                  <dd className="font-medium">{CASE_STATUS_LABELS[state.data.case.status]}</dd>
                </div>
                <div>
                  <dt className="text-amber-800">Hạn cứu đơn (tính từ giờ hãng quét)</dt>
                  <dd className="font-mono font-medium">{state.data.case.deadline_at}</dd>
                </div>
                <div>
                  <dt className="text-amber-800">Thời điểm tạo hồ sơ</dt>
                  <dd className="font-mono font-medium">{state.data.case.created_at}</dd>
                </div>
              </dl>
              <div>
                <Link
                  href="/exceptions"
                  className="inline-block text-xs font-semibold text-blue-700 underline-offset-2 hover:underline"
                >
                  Mở hộp công việc ngoại lệ để xử lý →
                </Link>
              </div>
            </div>
          ) : (
            <p role="status" className="text-sm text-emerald-800">
              Vận đơn hiện chưa chạm ngưỡng chậm lấy hàng hoặc kẹt trung chuyển.
            </p>
          )}

          {state.correlationId ? <CorrelationId value={state.correlationId} /> : null}
        </section>
      ) : null}
    </div>
  );
}

export function ExceptionDetectionPanel({ shipmentId }: { shipmentId: string }) {
  return (
    <SessionScreen
      title="Rà soát ngoại lệ vận đơn theo thời gian hãng quét"
      intro="Đánh giá chậm lấy hàng hoặc kẹt trung chuyển cho từng vận đơn và mở hồ sơ ngoại lệ với hạn cứu đơn tính từ mốc quét mới nhất của hãng."
    >
      {(token, onSessionInvalid) => (
        <RecordGate
          checkKey={`${token}:${shipmentId}`}
          check={(signal) => checkShipment(token, shipmentId, signal)}
          notFound={
            <NotFoundPanel
              message="Không tìm thấy vận đơn này trong cửa hàng của bạn."
              back={{ href: '/exceptions', label: 'Về hộp công việc ngoại lệ' }}
            />
          }
        >
          <ExceptionDetectionWorkspace
            shipmentId={shipmentId}
            token={token}
            onSessionInvalid={onSessionInvalid}
          />
        </RecordGate>
      )}
    </SessionScreen>
  );
}

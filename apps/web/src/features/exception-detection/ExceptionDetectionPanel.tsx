'use client';

import { ClipboardList, History, ScanSearch, SearchX } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import { RecordGate } from '@/components/notifications/StatePanels';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/EmptyState';
import { SectionCard } from '@/components/ui/SectionCard';
import { StatCard } from '@/components/ui/StatCard';
import { shipmentStatusTone, StatusBadge, type StatusTone } from '@/components/ui/StatusBadge';
import { SessionScreen, type SessionInvalid } from '@/features/cod-ledger/SessionScreen';
import { beginLedgerSession, isCurrentSession } from '@/features/cod-ledger/session-end';
import { formatTime, STATUS_LABEL as SHIPMENT_STATUS_LABEL } from '@/features/tracking/labels';
import { checkShipment } from '@/features/tracking/tracking-api';
import {
  detectShipmentExceptions,
  type ExceptionDetection,
  type ExceptionDetectionCase,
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

const EXCEPTION_TYPE_LABELS: Record<ExceptionDetectionCase['exception_type'], string> = {
  PICKUP_DELAY: 'Chậm lấy hàng',
  STUCK_IN_TRANSIT: 'Kẹt trung chuyển',
  DELIVERY_FAIL: 'Giao thất bại',
  STATUS_MISMATCH: 'Sai lệch trạng thái',
};

const CASE_STATUS_LABELS: Record<ExceptionDetectionCase['status'], string> = {
  OPEN: 'Đang mở',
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

const CASE_STATUS_TONES: Record<ExceptionDetectionCase['status'], StatusTone> = {
  OPEN: 'warn',
  ASSIGNED: 'info',
  CONTACTING: 'info',
  WAITING_CUSTOMER: 'warn',
  REATTEMPT_REQUESTED: 'info',
  WAITING_REATTEMPT: 'warn',
  RESCUED: 'ok',
  RETURNING: 'warn',
  RETURNED: 'neutral',
  UNRESOLVED: 'risk',
};

const TRACKING_LABEL = 'Lịch sử vận trình';
const WORKBOX_LABEL = 'Hộp công việc xử lý ngoại lệ';

function VietnamTime({ value }: { value: string }) {
  return (
    <time className="tabular-nums" dateTime={value} title={value}>
      {formatTime(value)}
    </time>
  );
}

function LookupCode({ code }: { code: string | null }) {
  return code ? (
    <p>
      Mã tra cứu: <code className="break-all">{code}</code>
    </p>
  ) : null;
}

function ExceptionDetectionResult({
  data,
  evaluatedAt,
  correlationId,
}: Extract<RunState, { kind: 'ready' }>) {
  const detectedCase = data.case;
  const outcome = !detectedCase
    ? 'Không phát sinh ngoại lệ'
    : data.opened
      ? 'Vừa mở hồ sơ ngoại lệ mới'
      : 'Đã có hồ sơ ngoại lệ trước đó';

  return (
    <div className="grid min-w-0 items-start gap-4 lg:grid-cols-4">
      <StatCard
        label="Hồ sơ ngoại lệ"
        value={detectedCase ? 1 : 0}
        valueText={detectedCase ? '1' : '0'}
        hint={outcome}
        tone={detectedCase ? 'warn' : 'neutral'}
        icon={ClipboardList}
      />
      <SectionCard title="Kết quả rà soát ngoại lệ" className="lg:col-span-3">
        <div className="space-y-4">
          <dl className="grid gap-3 text-sm sm:grid-cols-3">
            <div className="min-w-0 space-y-1">
              <dt className="text-(--text-secondary)">Trạng thái hãng ghi nhận</dt>
              <dd>
                {data.basis_status ? (
                  <StatusBadge
                    tone={shipmentStatusTone(data.basis_status)}
                    label={SHIPMENT_STATUS_LABEL[data.basis_status]}
                  />
                ) : (
                  'Chưa có sự kiện vận trình'
                )}
              </dd>
            </div>
            <div className="space-y-1">
              <dt className="text-(--text-secondary)">Thời điểm hãng quét</dt>
              <dd>
                {data.basis_occurred_at ? <VietnamTime value={data.basis_occurred_at} /> : '—'}
              </dd>
            </div>
            <div className="space-y-1">
              <dt className="text-(--text-secondary)">Rà soát lúc (giờ Việt Nam)</dt>
              <dd>
                <VietnamTime value={evaluatedAt} />
              </dd>
            </div>
          </dl>

          {detectedCase ? (
            <div className="space-y-3 border-t border-(--border-subtle) pt-4">
              <p role="status" className="font-semibold">
                {EXCEPTION_TYPE_LABELS[detectedCase.exception_type]}
              </p>
              <dl className="grid gap-3 text-sm sm:grid-cols-3">
                <div className="min-w-0 space-y-1">
                  <dt className="text-(--text-secondary)">Trạng thái xử lý</dt>
                  <dd>
                    <StatusBadge
                      tone={CASE_STATUS_TONES[detectedCase.status]}
                      label={CASE_STATUS_LABELS[detectedCase.status]}
                    />
                  </dd>
                </div>
                <div className="space-y-1">
                  <dt className="text-(--text-secondary)">Hạn cứu đơn (từ giờ hãng quét)</dt>
                  <dd className="font-semibold">
                    <VietnamTime value={detectedCase.deadline_at} />
                  </dd>
                </div>
                <div className="space-y-1">
                  <dt className="text-(--text-secondary)">Thời điểm tạo hồ sơ</dt>
                  <dd>
                    <VietnamTime value={detectedCase.created_at} />
                  </dd>
                </div>
              </dl>
              <Button asChild variant="secondary" className="whitespace-normal text-center">
                <Link href="/exceptions">
                  <ClipboardList aria-hidden="true" />
                  Mở hộp công việc ngoại lệ để xử lý
                </Link>
              </Button>
            </div>
          ) : (
            <EmptyState
              variant="plain"
              kind="all-clear"
              title="Chưa cần mở hồ sơ"
              description="Vận đơn hiện chưa chạm ngưỡng chậm lấy hàng hoặc kẹt trung chuyển."
            />
          )}

          {detectedCase || correlationId ? (
            <details className="empty-state-details">
              <summary>Chi tiết kỹ thuật</summary>
              <div className="mt-1 space-y-1 text-meta text-(--text-muted)">
                {detectedCase ? (
                  <p>
                    Mã hồ sơ ngoại lệ: <code className="break-all">{detectedCase.id}</code>
                  </p>
                ) : null}
                <LookupCode code={correlationId} />
              </div>
            </details>
          ) : null}
        </div>
      </SectionCard>
    </div>
  );
}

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
  const trackingPath = `/shipments/${encodeURIComponent(shipmentId)}/tracking`;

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
    <div className="space-y-4">
      <SectionCard
        title="Kiểm tra mốc quét của hãng"
        description="Chạy lại không tạo trùng hồ sơ ngoại lệ."
      >
        <div className="space-y-4">
          <ul className="grid gap-3 text-sm text-(--text-secondary) sm:grid-cols-2">
            <li>
              <strong className="block text-(--text-primary)">Chậm lấy hàng</strong>
              Từ 24 giờ ở trạng thái đang lấy hàng; hạn cứu đơn là 30 giờ từ lúc hãng quét.
            </li>
            <li>
              <strong className="block text-(--text-primary)">Kẹt trung chuyển</strong>
              Từ 48 giờ ở trạng thái đang vận chuyển; hạn cứu đơn là 96 giờ từ lúc hãng quét.
            </li>
          </ul>
          <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
            <Button disabled={state.kind === 'running'} onClick={() => void handleRunDetection()}>
              <ScanSearch aria-hidden="true" />
              {state.kind === 'running' ? 'Đang rà soát vận đơn…' : 'Chạy kiểm tra ngoại lệ'}
            </Button>
            <Button asChild variant="secondary" className="whitespace-normal text-center">
              <Link href={trackingPath}>
                <History aria-hidden="true" /> {TRACKING_LABEL}
              </Link>
            </Button>
            <Button asChild variant="secondary" className="whitespace-normal text-center">
              <Link href="/exceptions">
                <ClipboardList aria-hidden="true" /> {WORKBOX_LABEL}
              </Link>
            </Button>
          </div>
        </div>
      </SectionCard>

      {state.kind === 'forbidden' ? (
        <SectionCard>
          <EmptyState
            variant="plain"
            kind="forbidden"
            testId="state-forbidden"
            title="Bạn không có quyền rà soát ngoại lệ"
            description="Tài khoản cần quyền theo dõi ngoại lệ và phải thuộc một cửa hàng."
            details={state.correlationId ? <LookupCode code={state.correlationId} /> : undefined}
            action={
              <div className="flex flex-wrap justify-center gap-2">
                <Button asChild variant="secondary" className="whitespace-normal text-center">
                  <Link href={trackingPath}>{TRACKING_LABEL}</Link>
                </Button>
                <Button asChild variant="secondary" className="whitespace-normal text-center">
                  <Link href="/exceptions">{WORKBOX_LABEL}</Link>
                </Button>
              </div>
            }
          />
        </SectionCard>
      ) : null}

      {state.kind === 'not_found' ? (
        <SectionCard>
          <EmptyState
            variant="plain"
            kind="error"
            icon={SearchX}
            title="Không tìm thấy vận đơn"
            description="Vận đơn không có trong phạm vi kho hoặc chi nhánh bạn được truy cập."
            details={state.correlationId ? <LookupCode code={state.correlationId} /> : undefined}
          />
        </SectionCard>
      ) : null}

      {state.kind === 'error' ? (
        <SectionCard>
          <EmptyState
            variant="plain"
            kind="error"
            testId="state-error"
            title="Không thể chạy rà soát ngoại lệ"
            description={state.message}
            details={state.correlationId ? <LookupCode code={state.correlationId} /> : undefined}
            action={
              <Button variant="secondary" onClick={() => void handleRunDetection()}>
                Thử lại
              </Button>
            }
          />
        </SectionCard>
      ) : null}

      {state.kind === 'ready' ? <ExceptionDetectionResult {...state} /> : null}
    </div>
  );
}

export function ExceptionDetectionPanel({ shipmentId }: { shipmentId: string }) {
  return (
    <SessionScreen
      title="Rà soát ngoại lệ vận đơn"
      intro="Phát hiện chậm lấy hàng hoặc kẹt trung chuyển từ mốc quét mới nhất của hãng."
      headerIcon={ScanSearch}
      discloseReference
    >
      {(token, onSessionInvalid) => (
        <RecordGate
          checkKey={`${token}:${shipmentId}`}
          check={(signal) => checkShipment(token, shipmentId, signal)}
          notFound={
            <SectionCard>
              <EmptyState
                variant="plain"
                kind="error"
                icon={SearchX}
                testId="state-record-not-found"
                title="Không tìm thấy vận đơn"
                description="Không tìm thấy vận đơn này trong cửa hàng của bạn."
                action={
                  <Button asChild variant="secondary" className="whitespace-normal text-center">
                    <Link href="/exceptions">Về hộp công việc ngoại lệ</Link>
                  </Button>
                }
              />
            </SectionCard>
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

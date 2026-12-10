'use client';

import { ClipboardCheck, ReceiptText } from 'lucide-react';
import Link from 'next/link';
import { useRef, useState } from 'react';
import { CorrelationId } from '@/components/notifications/StatePanels';
import { EmptyState } from '@/components/ui/EmptyState';
import { SectionCard } from '@/components/ui/SectionCard';
import { StatCard } from '@/components/ui/StatCard';
import { StatusBadge } from '@/components/ui/StatusBadge';
import { SessionScreen, type SessionInvalid } from '@/features/cod-ledger/SessionScreen';
import { beginLedgerSession, isCurrentSession } from '@/features/cod-ledger/session-end';
import {
  type BillableEventsRecordResult,
  recordStatementBillableEvents,
  validateStatementId,
} from './billable-events-api';

const NAV_LINKS = [
  { href: '/settings/billing', label: 'Bảng kê sử dụng & tính phí' },
  { href: '/reconciliation/carrier-statements', label: 'Bảng kê hãng vận chuyển' },
];

function BillableEventsWorkspace({
  token,
  onSessionInvalid,
}: {
  token: string;
  onSessionInvalid: SessionInvalid;
}) {
  const [statementId, setStatementId] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [clientError, setClientError] = useState<string | null>(null);
  const statementIdRef = useRef<HTMLInputElement>(null);
  const [forbiddenCid, setForbiddenCid] = useState<string | null | undefined>(undefined);
  const [notice, setNotice] = useState<{
    tone: 'warning' | 'error';
    message: string;
    correlationId: string | null;
  } | null>(null);
  const [serverError, setServerError] = useState<{
    message: string;
    correlationId: string | null;
  } | null>(null);
  const [result, setResult] = useState<{
    data: BillableEventsRecordResult;
    correlationId: string | null;
  } | null>(null);

  async function executeRecord() {
    const validationError = validateStatementId(statementId);
    if (validationError) {
      setClientError(validationError);
      statementIdRef.current?.focus();
      return;
    }

    const session = beginLedgerSession(token);
    setClientError(null);
    setNotice(null);
    setServerError(null);
    setSubmitting(true);
    try {
      const res = await recordStatementBillableEvents(token, statementId);
      if (!isCurrentSession(session)) return;
      if (!res.ok) {
        if (res.kind === 'unauthorized') {
          onSessionInvalid(session, res.correlationId);
          return;
        }
        if (res.kind === 'forbidden') {
          setForbiddenCid(res.correlationId);
          return;
        }
        if (res.kind === 'not_found') {
          setResult(null);
          setNotice({
            tone: 'warning',
            message: 'Không tìm thấy bảng kê HVC hoặc bảng kê nằm ngoài phạm vi chi nhánh/kho.',
            correlationId: res.correlationId,
          });
          return;
        }
        if (res.kind === 'conflict') {
          setResult(null);
          setNotice({
            tone: 'warning',
            message:
              'Bảng kê vẫn là bản nháp. Chỉ bảng kê đã đối soát hoặc đã đóng mới được ghi nhận sự kiện tính phí.',
            correlationId: res.correlationId,
          });
          return;
        }
        setServerError({
          message:
            res.kind === 'network'
              ? 'Không thể kết nối tới máy chủ để ghi nhận sự kiện tính phí.'
              : 'Đã xảy ra lỗi hệ thống khi ghi nhận sự kiện tính phí.',
          correlationId: res.correlationId,
        });
        return;
      }
      setResult({ data: res.data, correlationId: res.correlationId });
    } finally {
      if (isCurrentSession(session)) setSubmitting(false);
    }
  }

  function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    void executeRecord();
  }

  if (forbiddenCid !== undefined) {
    return (
      <SectionCard ariaLabel="Quyền ghi nhận sự kiện tính phí">
        <div role="alert" data-testid="state-forbidden">
          <EmptyState
            kind="forbidden"
            variant="plain"
            title="Bạn không có quyền xem nội dung này (403)"
            description="Tài khoản chưa được cấp quyền hoàn tất đối soát và ghi nhận sự kiện tính phí."
            action={
              <div className="flex flex-wrap justify-center gap-2">
                {NAV_LINKS.map(({ href, label }) => (
                  <Link key={href} href={href} className="btn-secondary">
                    {label}
                  </Link>
                ))}
              </div>
            }
          >
            <CorrelationId value={forbiddenCid} disclosure />
          </EmptyState>
        </div>
      </SectionCard>
    );
  }

  return (
    <div className="console-stack">
      <SectionCard
        title="Ghi nhận sự kiện tính phí từ bảng kê đã kết luận"
        description="Mỗi vận đơn chỉ được tính phí một lần trên mỗi tài khoản hãng vận chuyển. Chạy lại hoặc sửa bảng kê không tính phí trùng."
        icon={ReceiptText}
      >
        <div className="space-y-4">
          <div className="flex flex-wrap gap-2">
            {NAV_LINKS.map(({ href, label }) => (
              <Link key={href} href={href} className="btn-secondary">
                {label}
              </Link>
            ))}
          </div>
          <form onSubmit={handleSubmit} className="space-y-4">
            <div className="max-w-xl space-y-1">
              <label htmlFor="billable-statement-id" className="block text-sm font-medium">
                Mã bảng kê HVC
              </label>
              <p id="billable-statement-id-help" className="text-sm text-(--text-secondary)">
                Dán mã từ bảng kê đã đối soát hoặc đã đóng.
              </p>
              <input
                ref={statementIdRef}
                id="billable-statement-id"
                type="text"
                aria-invalid={clientError ? true : undefined}
                aria-describedby={
                  clientError
                    ? 'billable-statement-id-help billable-statement-id-error'
                    : 'billable-statement-id-help'
                }
                placeholder="Dán mã bảng kê"
                value={statementId}
                onChange={(event) => {
                  setStatementId(event.target.value);
                  setClientError(null);
                }}
                className="modern-input w-full"
              />
            </div>

            {clientError && (
              <p
                id="billable-statement-id-error"
                role="alert"
                className="text-sm font-medium text-(--status-risk-text)"
              >
                {clientError}
              </p>
            )}

            <button type="submit" disabled={submitting} className="btn-primary">
              <ClipboardCheck aria-hidden="true" size={16} />
              {submitting ? 'Đang ghi nhận...' : 'Ghi nhận sự kiện tính phí'}
            </button>
          </form>
        </div>
      </SectionCard>

      {notice && (
        <SectionCard ariaLabel="Bảng kê chưa đủ điều kiện">
          <div
            role="alert"
            className="space-y-2 rounded-lg border border-(--status-warn-border) bg-(--status-warn-bg) p-3 text-sm text-(--status-warn-text)"
          >
            <p className="font-medium">{notice.message}</p>
            <CorrelationId value={notice.correlationId} disclosure />
          </div>
        </SectionCard>
      )}

      {serverError && (
        <SectionCard ariaLabel="Lỗi ghi nhận sự kiện tính phí">
          <EmptyState
            kind="error"
            variant="plain"
            title="Không thể ghi nhận sự kiện tính phí"
            description={serverError.message}
            testId="state-error"
            action={
              <button type="button" className="btn-secondary" onClick={() => void executeRecord()}>
                Thử lại
              </button>
            }
          >
            <CorrelationId value={serverError.correlationId} disclosure />
          </EmptyState>
        </SectionCard>
      )}

      {result && (
        <div
          className="console-stack"
          role="status"
          aria-labelledby="billable-events-result-heading"
        >
          <SectionCard ariaLabel="Kết quả ghi nhận">
            <div className="space-y-2">
              <div className="flex flex-wrap items-center gap-2">
                <h2 id="billable-events-result-heading" className="console-card-title">
                  {result.data.recorded > 0
                    ? 'Đã ghi nhận ' + result.data.recorded + ' sự kiện tính phí mới'
                    : 'Lệnh chạy lặp lại an toàn — không phát sinh sự kiện tính phí mới'}
                </h2>
                <StatusBadge
                  tone={result.data.recorded ? 'ok' : 'neutral'}
                  label={result.data.recorded ? 'Ghi nhận thành công' : 'Không phát sinh'}
                />
              </div>
              <CorrelationId value={result.correlationId} disclosure />
            </div>
          </SectionCard>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <StatCard
              label="Mới ghi nhận lần này"
              value={result.data.recorded}
              valueText={String(result.data.recorded)}
              tone={result.data.recorded ? 'ok' : 'neutral'}
            />
            <StatCard
              label="Vận đơn tính phí từ bảng kê này"
              value={result.data.billed_waybills}
              tone={result.data.billed_waybills ? 'info' : 'neutral'}
            />
            <StatCard
              label="Đã tính phí ở bảng kê khác"
              value={result.data.already_billed_waybills}
              tone={result.data.already_billed_waybills ? 'info' : 'neutral'}
            />
            <StatCard
              label="Dòng không đủ điều kiện tính phí"
              value={result.data.not_billable_rows}
              tone={result.data.not_billable_rows ? 'warn' : 'neutral'}
            />
          </div>
        </div>
      )}
    </div>
  );
}

export function BillableEventsPanel() {
  return (
    <SessionScreen
      title="Ghi nhận sự kiện tính phí theo vận đơn"
      intro="Ghi nhận từ bảng kê hãng vận chuyển đã hoàn tất đối soát, không tính phí trùng khi chạy lại."
      headerIcon={ReceiptText}
      discloseReference
    >
      {(token, onSessionInvalid) => (
        <BillableEventsWorkspace token={token} onSessionInvalid={onSessionInvalid} />
      )}
    </SessionScreen>
  );
}

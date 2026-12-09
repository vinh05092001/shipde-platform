'use client';

import Link from 'next/link';
import { useRef, useState } from 'react';
import { CorrelationId, ErrorPanel, ForbiddenPanel } from '@/components/notifications/StatePanels';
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
              'Bảng kê vẫn đang ở trạng thái DRAFT. Chỉ bảng kê đã hoàn tất đối soát (RECONCILED hoặc CLOSED) mới được ghi nhận sự kiện tính phí.',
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
      <ForbiddenPanel
        message="Tài khoản chưa được cấp quyền hoàn tất đối soát và ghi nhận sự kiện tính phí (reconciliation:run_review_audit)."
        correlationId={forbiddenCid}
        links={NAV_LINKS}
      />
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-slate-600">
          Theo DEC-012 & BR-BIL-01…03: mỗi vận đơn chỉ phát sinh đúng 1 sự kiện tính phí trên mỗi
          tài khoản HVC ở lần đối soát kết luận đầu tiên. Chạy lại hoặc sửa đổi bảng kê không tính
          phí trùng.
        </p>
        <div className="flex flex-wrap gap-3 text-sm">
          {NAV_LINKS.map((link) => (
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

      <section
        aria-labelledby="billable-events-form-heading"
        className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs"
      >
        <h2 id="billable-events-form-heading" className="text-base font-semibold text-slate-900">
          Ghi nhận sự kiện tính phí từ bảng kê đã kết luận
        </h2>
        <form onSubmit={handleSubmit} className="mt-4 space-y-4">
          <div>
            <label
              htmlFor="billable-statement-id"
              className="block text-sm font-medium text-slate-700"
            >
              Mã bảng kê HVC (UUID — trạng thái RECONCILED hoặc CLOSED)
            </label>
            <input
              ref={statementIdRef}
              id="billable-statement-id"
              type="text"
              aria-invalid={clientError ? true : undefined}
              aria-describedby={clientError ? 'billable-statement-id-error' : undefined}
              placeholder="11111111-1111-4111-8111-111111111111"
              value={statementId}
              onChange={(e) => {
                setStatementId(e.target.value);
                setClientError(null);
              }}
              className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm text-slate-900"
            />
          </div>

          {clientError ? (
            <p
              id="billable-statement-id-error"
              role="alert"
              className="text-sm font-medium text-rose-700"
            >
              {clientError}
            </p>
          ) : null}

          <button
            type="submit"
            disabled={submitting}
            className="rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50"
          >
            {submitting ? 'Đang ghi nhận...' : 'Ghi nhận sự kiện tính phí'}
          </button>
        </form>
      </section>

      {notice ? (
        <div
          role="alert"
          className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-950 space-y-1"
        >
          <p className="font-medium">{notice.message}</p>
          {notice.correlationId ? <CorrelationId value={notice.correlationId} /> : null}
        </div>
      ) : null}

      {serverError ? (
        <ErrorPanel
          title="Không thể ghi nhận sự kiện tính phí"
          error={serverError}
          onRetry={() => void executeRecord()}
        />
      ) : null}

      {result ? (
        <section
          role="status"
          aria-labelledby="billable-events-result-heading"
          className="rounded-xl border border-emerald-200 bg-white p-5 shadow-xs space-y-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2
              id="billable-events-result-heading"
              className="text-base font-semibold text-slate-900"
            >
              {result.data.recorded > 0
                ? `Đã ghi nhận ${result.data.recorded} sự kiện tính phí mới`
                : 'Lệnh chạy lặp lại an toàn — không phát sinh sự kiện tính phí mới (recorded: 0)'}
            </h2>
            <span className="font-mono text-xs text-slate-600">{result.data.statement_id}</span>
          </div>

          <dl className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <div className="rounded-lg bg-emerald-50 p-3">
              <dt className="text-xs text-emerald-800">Mới ghi nhận lần này</dt>
              <dd className="mt-1 text-2xl font-bold text-emerald-950">{result.data.recorded}</dd>
            </div>
            <div className="rounded-lg bg-slate-50 p-3">
              <dt className="text-xs text-slate-600">Vận đơn tính phí từ bảng kê này</dt>
              <dd className="mt-1 text-2xl font-bold text-slate-900">
                {result.data.billed_waybills}
              </dd>
            </div>
            <div className="rounded-lg bg-slate-50 p-3">
              <dt className="text-xs text-slate-600">Đã tính phí ở bảng kê khác</dt>
              <dd className="mt-1 text-2xl font-bold text-slate-900">
                {result.data.already_billed_waybills}
              </dd>
            </div>
            <div className="rounded-lg bg-slate-50 p-3">
              <dt className="text-xs text-slate-600">Dòng không đủ điều kiện tính phí</dt>
              <dd className="mt-1 text-2xl font-bold text-slate-900">
                {result.data.not_billable_rows}
              </dd>
            </div>
          </dl>

          {result.correlationId ? <CorrelationId value={result.correlationId} /> : null}
        </section>
      ) : null}
    </div>
  );
}

export function BillableEventsPanel() {
  return (
    <SessionScreen
      title="Ghi nhận sự kiện tính phí theo vận đơn"
      intro="Chốt sự kiện tính phí (idempotent, một lần duy nhất cho mỗi vận đơn trên mỗi tài khoản HVC) từ bảng kê hãng vận chuyển đã hoàn tất đối soát."
    >
      {(token, onSessionInvalid) => (
        <BillableEventsWorkspace token={token} onSessionInvalid={onSessionInvalid} />
      )}
    </SessionScreen>
  );
}

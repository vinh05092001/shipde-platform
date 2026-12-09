'use client';

import Link from 'next/link';
import { useRef, useState } from 'react';
import { CorrelationId, ErrorPanel, ForbiddenPanel } from '@/components/notifications/StatePanels';
import { CarrierAccountPicker } from '@/features/carriers/accounts/CarrierAccountPicker';
import { SessionScreen, type SessionInvalid } from '@/features/cod-ledger/SessionScreen';
import { beginLedgerSession, isCurrentSession } from '@/features/cod-ledger/session-end';
import {
  lookupWaybillMatch,
  validateWaybillMatchQuery,
  type WaybillMatch,
} from './secondary-waybill-match-api';

const NAV_LINKS = [
  { href: '/reconciliation/carrier-statements', label: 'Bảng kê hãng vận chuyển' },
  { href: '/reconciliation/audit-dashboard', label: 'Bảng điều khiển đối soát' },
];

const REASON_LABELS: Record<NonNullable<WaybillMatch['reason']>, string> = {
  NO_CANDIDATE:
    'Không tìm thấy vận đơn nào khớp trên tài khoản HVC đã chọn (so khớp chính xác phân biệt chữ hoa/thường).',
  AMBIGUOUS_CANDIDATES:
    'Có từ 2 vận đơn trở lên cùng khớp — hệ thống không tự chọn, cần nhân sự xử lý ở hàng đợi ghép tay.',
  NO_SOURCE_ORDER_ID:
    'Không khớp theo mã vận đơn và chưa truyền mã đơn hàng nguồn (source_order_id) cho quy tắc phụ.',
};

type MatchField = 'carrierAccountId' | 'waybill' | 'sourceOrderId';

// validateWaybillMatchQuery checks fields in this order and names the field in each message.
function fieldForError(message: string): MatchField {
  if (message.includes('tài khoản HVC')) return 'carrierAccountId';
  if (message.includes('source_order_id')) return 'sourceOrderId';
  return 'waybill';
}

function SecondaryWaybillMatchWorkspace({
  token,
  onSessionInvalid,
}: {
  token: string;
  onSessionInvalid: SessionInvalid;
}) {
  const [carrierAccountId, setCarrierAccountId] = useState('');
  const [waybill, setWaybill] = useState('');
  const [sourceOrderId, setSourceOrderId] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [clientError, setClientError] = useState<string | null>(null);
  const [errorField, setErrorField] = useState<MatchField | null>(null);
  const fieldRefs = {
    waybill: useRef<HTMLInputElement>(null),
    sourceOrderId: useRef<HTMLInputElement>(null),
  };
  // The account picker is a select, or the typed UUID when its list cannot load.
  const accountRef = useRef<HTMLInputElement | HTMLSelectElement | null>(null);
  const invalidProps = (field: MatchField) =>
    errorField === field
      ? { 'aria-invalid': true as const, 'aria-describedby': 'waybill-match-form-error' }
      : {};
  const clearMark = (field: MatchField) => {
    if (errorField === field) {
      setErrorField(null);
      setClientError(null);
    }
  };
  const [forbiddenCid, setForbiddenCid] = useState<string | null | undefined>(undefined);
  const [notFoundCid, setNotFoundCid] = useState<string | null | undefined>(undefined);
  const [serverError, setServerError] = useState<{
    message: string;
    correlationId: string | null;
  } | null>(null);
  const [result, setResult] = useState<{
    data: WaybillMatch;
    correlationId: string | null;
  } | null>(null);

  async function executeLookup() {
    const validationError = validateWaybillMatchQuery({
      carrierAccountId,
      waybill,
      sourceOrderId,
    });
    if (validationError) {
      const field = fieldForError(validationError);
      setClientError(validationError);
      setErrorField(field);
      (field === 'carrierAccountId' ? accountRef : fieldRefs[field]).current?.focus();
      return;
    }
    setErrorField(null);

    const session = beginLedgerSession(token);
    setClientError(null);
    setNotFoundCid(undefined);
    setServerError(null);
    setSubmitting(true);
    try {
      const res = await lookupWaybillMatch(token, {
        carrierAccountId,
        waybill,
        sourceOrderId,
      });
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
          setNotFoundCid(res.correlationId);
          return;
        }
        setServerError({
          message:
            res.kind === 'validation'
              ? 'Tham số tra cứu chưa đúng quy định (kiểm tra UUID tài khoản, mã vận đơn và source_order_id).'
              : res.kind === 'network'
                ? 'Không thể kết nối tới máy chủ để tra cứu đối khớp vận đơn.'
                : 'Đã xảy ra lỗi hệ thống khi tra cứu đối khớp vận đơn.',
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
    void executeLookup();
  }

  if (forbiddenCid !== undefined) {
    return (
      <ForbiddenPanel
        message="Tài khoản chưa được cấp quyền chạy/xem kiểm toán đối soát (reconciliation:run_review_audit)."
        correlationId={forbiddenCid}
        links={NAV_LINKS}
      />
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-slate-600">
          Quy tắc chính (mã vận đơn chuẩn hóa) luôn chạy trước; quy tắc phụ theo{' '}
          <span className="font-mono">source_order_id</span> chỉ chạy khi quy tắc chính không tìm
          thấy và chỉ khớp khi có duy nhất 1 vận đơn thuộc cùng tài khoản HVC.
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
        aria-labelledby="waybill-match-form-heading"
        className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs"
      >
        <h2 id="waybill-match-form-heading" className="text-base font-semibold text-slate-900">
          Tra cứu đối khớp vận đơn (chính & phụ theo mã đơn nguồn)
        </h2>
        <form onSubmit={handleSubmit} className="mt-4 space-y-4">
          <div className="grid gap-4 md:grid-cols-3">
            <div>
              <label
                htmlFor="match-account-id"
                className="block text-sm font-medium text-slate-700"
              >
                Tài khoản HVC
              </label>
              <CarrierAccountPicker
                token={token}
                controlRef={accountRef}
                invalid={errorField === 'carrierAccountId'}
                describedBy={
                  errorField === 'carrierAccountId' ? 'waybill-match-form-error' : undefined
                }
                id="match-account-id"
                placeholder="11111111-1111-4111-8111-111111111111"
                value={carrierAccountId}
                onChange={(value) => {
                  setCarrierAccountId(value);
                  clearMark('carrierAccountId');
                }}
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900"
              />
            </div>

            <div>
              <label htmlFor="match-waybill" className="block text-sm font-medium text-slate-700">
                Mã vận đơn (Waybill)
              </label>
              <input
                ref={fieldRefs.waybill}
                {...invalidProps('waybill')}
                id="match-waybill"
                type="text"
                placeholder="VD: GHN999888"
                value={waybill}
                onChange={(e) => {
                  setWaybill(e.target.value);
                  clearMark('waybill');
                }}
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm text-slate-900"
              />
            </div>

            <div>
              <label
                htmlFor="match-source-order-id"
                className="block text-sm font-medium text-slate-700"
              >
                Mã đơn hàng nguồn (tùy chọn, khớp chính xác hoa/thường)
              </label>
              <input
                ref={fieldRefs.sourceOrderId}
                {...invalidProps('sourceOrderId')}
                id="match-source-order-id"
                type="text"
                placeholder="VD: DH-2026-001"
                value={sourceOrderId}
                onChange={(e) => {
                  setSourceOrderId(e.target.value);
                  clearMark('sourceOrderId');
                }}
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm text-slate-900"
              />
            </div>
          </div>

          {clientError ? (
            <p
              id="waybill-match-form-error"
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
            {submitting ? 'Đang đối khớp...' : 'Kiểm tra đối khớp'}
          </button>
        </form>
      </section>

      {notFoundCid !== undefined ? (
        <div
          role="alert"
          className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-950 space-y-1"
        >
          <p className="font-medium">
            Không tìm thấy tài khoản HVC hoặc vận đơn khớp nằm ngoài phạm vi chi nhánh/kho được cấp
            quyền.
          </p>
          {notFoundCid ? <CorrelationId value={notFoundCid} /> : null}
        </div>
      ) : null}

      {serverError ? (
        <ErrorPanel
          title="Không thể tra cứu đối khớp vận đơn"
          error={serverError}
          onRetry={() => void executeLookup()}
        />
      ) : null}

      {result ? (
        <section
          role="status"
          aria-labelledby="waybill-match-result-heading"
          className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs space-y-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2
              id="waybill-match-result-heading"
              className="text-base font-semibold text-slate-900"
            >
              Kết quả đối khớp
            </h2>
            <div className="flex flex-wrap gap-2">
              <span
                className={`inline-flex rounded-full px-3 py-1 text-xs font-semibold ${
                  result.data.status === 'MATCHED'
                    ? 'bg-emerald-100 text-emerald-900'
                    : result.data.status === 'AMBIGUOUS'
                      ? 'bg-amber-100 text-amber-900'
                      : 'bg-slate-200 text-slate-800'
                }`}
              >
                {result.data.status}
              </span>
              <span className="inline-flex rounded-full bg-blue-100 px-3 py-1 text-xs font-semibold text-blue-900">
                {result.data.rule === 'SECONDARY_EXACT'
                  ? 'Quy tắc phụ: SECONDARY_EXACT'
                  : 'Quy tắc chính: PRIMARY_EXACT'}
              </span>
            </div>
          </div>

          <dl className="grid gap-3 sm:grid-cols-3 text-sm">
            <div className="rounded-lg bg-slate-50 p-3">
              <dt className="text-xs text-slate-500">Mã vận đơn chuẩn hóa (v1)</dt>
              <dd className="mt-1 font-mono font-semibold text-slate-900">
                {result.data.normalized_waybill}
              </dd>
            </div>
            <div className="rounded-lg bg-slate-50 p-3">
              <dt className="text-xs text-slate-500">Mã đơn nguồn đã gửi</dt>
              <dd className="mt-1 font-mono text-slate-900">
                {result.data.source_order_id ?? 'Không truyền'}
              </dd>
            </div>
            <div className="rounded-lg bg-slate-50 p-3">
              <dt className="text-xs text-slate-500">Tài khoản HVC</dt>
              <dd className="mt-1 font-mono text-xs text-slate-700">
                {result.data.carrier_account_id}
              </dd>
            </div>
          </dl>

          {result.data.reason ? (
            <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-950">
              <span className="font-mono font-semibold">{result.data.reason}</span>:{' '}
              {REASON_LABELS[result.data.reason]}
            </div>
          ) : null}

          {result.data.shipment ? (
            <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-4 space-y-2 text-sm text-emerald-950">
              <p className="font-semibold">
                Đã khớp duy nhất vận đơn {result.data.shipment.tracking_code} (
                {result.data.shipment.carrier_code})
              </p>
              <p className="text-xs">
                Mã đơn:{' '}
                <span className="font-mono font-semibold">{result.data.shipment.order_code}</span> ·
                Trạng thái: <span className="font-mono">{result.data.shipment.current_status}</span>
              </p>
              <div className="flex flex-wrap gap-3 text-xs">
                <Link
                  href={`/shipments/${encodeURIComponent(result.data.shipment.id)}/expected-fee`}
                  className="font-medium text-blue-800 underline-offset-2 hover:underline"
                >
                  Xem cước dự kiến vận đơn
                </Link>
                <Link
                  href={`/shipments/${encodeURIComponent(result.data.shipment.id)}/fee-discrepancies`}
                  className="font-medium text-blue-800 underline-offset-2 hover:underline"
                >
                  Xem chênh lệch phí
                </Link>
              </div>
            </div>
          ) : null}

          {result.correlationId ? <CorrelationId value={result.correlationId} /> : null}
        </section>
      ) : null}
    </div>
  );
}

export function SecondaryWaybillMatchPanel() {
  return (
    <SessionScreen
      title="Tra cứu đối khớp vận đơn & mã đơn nguồn"
      intro="Kiểm tra nhanh một vận đơn trên bảng kê theo quy tắc chính (mã vận đơn chuẩn hóa) và quy tắc phụ duy nhất theo mã đơn hàng nguồn (source_order_id)."
    >
      {(token, onSessionInvalid) => (
        <SecondaryWaybillMatchWorkspace token={token} onSessionInvalid={onSessionInvalid} />
      )}
    </SessionScreen>
  );
}

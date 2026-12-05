'use client';

import type { FeeDiscrepancyReport } from '@shipde/contracts';
import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  CorrelationId,
  ErrorPanel,
  ForbiddenPanel,
  LoadingPanel,
} from '@/components/notifications/StatePanels';
import { isUuid } from '@/features/cod-ledger/cod-ledger-api';
import { type SessionInvalid, SessionScreen } from '@/features/cod-ledger/SessionScreen';
import { beginLedgerSession, isCurrentSession } from '@/features/cod-ledger/session-end';
import { formatVnd } from '@/features/finding-cases/case-labels';
import { FeeDiscrepancyError, fetchShipmentFeeDiscrepancies } from './fee-discrepancies-api';

type ComponentName = FeeDiscrepancyReport['lines'][number]['components'][number]['component'];
type OutcomeName = FeeDiscrepancyReport['lines'][number]['components'][number]['outcome'];
type ReasonName = NonNullable<
  FeeDiscrepancyReport['lines'][number]['components'][number]['reason']
>;

const COMPONENT_LABELS: Record<ComponentName, string> = {
  FREIGHT: 'Cước chính',
  SURCHARGE: 'Phụ phí',
  COD_FEE: 'Phí thu hộ COD',
  INSURANCE: 'Phí bảo hiểm',
  RETURN: 'Phí hoàn hàng',
  VAT: 'Thuế GTGT (VAT)',
};

const OUTCOME_BADGE: Record<OutcomeName, { label: string; className: string }> = {
  MATCHED: { label: 'Khớp', className: 'bg-emerald-50 text-emerald-800 border-emerald-200' },
  OVERCHARGED: {
    label: 'Nghi ngờ thu thừa',
    className: 'bg-rose-50 text-rose-800 border-rose-200',
  },
  UNDERCHARGED: {
    label: 'Nghi ngờ thu thiếu',
    className: 'bg-sky-50 text-sky-800 border-sky-200',
  },
  UNVERIFIABLE: {
    label: 'Chưa kiểm chứng được',
    className: 'bg-slate-100 text-slate-700 border-slate-300',
  },
};

const REASON_LABELS: Record<ReasonName, string> = {
  NOT_REPORTED: 'Hãng không báo khoản phí này',
  EXPECTED_FEE_UNAVAILABLE: 'Không tính được cước dự kiến',
  NO_RULE: 'Chưa có quy tắc kiểm tra',
  NO_APPROVED_RATE: 'Chưa có phiên bản bảng giá đã duyệt cho VAT',
  RATE_VERSION_AMBIGUOUS: 'Nhiều phiên bản bảng giá bất đồng quy tắc VAT',
  VAT_BASE_INCOMPLETE: 'Thiếu cột phí cấu thành cơ sở tính VAT',
};

const FORBIDDEN_LINKS = [
  { href: '/reconciliation/audit-dashboard', label: 'Về bảng kiểm toán' },
  { href: '/dashboard', label: 'Về trang tổng quan' },
];

function formatVatRate(bps: number): string {
  const pct = bps / 100;
  return `${pct.toLocaleString('vi-VN', { maximumFractionDigits: 2 })}%`;
}

type ViewState =
  | { kind: 'loading' }
  | { kind: 'forbidden'; correlationId: string | null }
  | { kind: 'error'; message: string; correlationId: string | null }
  | {
      kind: 'ready';
      report: FeeDiscrepancyReport;
      correlationId: string;
      evaluatedAt: string;
    };

function FeeDiscrepancyContent({
  shipmentId,
  token,
  onSessionInvalid,
}: {
  shipmentId: string;
  token: string;
  onSessionInvalid: SessionInvalid;
}) {
  const validId = isUuid(shipmentId);
  const [view, setView] = useState<ViewState>(() =>
    validId
      ? { kind: 'loading' }
      : {
          kind: 'error',
          message: 'Không tìm thấy vận đơn hoặc tài khoản hãng nằm ngoài phạm vi được cấp.',
          correlationId: null,
        }
  );
  const [reloadTick, setReloadTick] = useState(0);
  const abortRef = useRef<AbortController | null>(null);

  const handleRetry = useCallback(() => {
    setView({ kind: 'loading' });
    setReloadTick((n) => n + 1);
  }, []);

  useEffect(() => {
    if (!validId) return;
    abortRef.current?.abort();
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    const session = beginLedgerSession(token);
    const tick = reloadTick;

    fetchShipmentFeeDiscrepancies(shipmentId, ctrl.signal)
      .then((res) => {
        if (tick !== reloadTick || !isCurrentSession(session)) return;
        setView({
          kind: 'ready',
          report: res.report,
          correlationId: res.correlationId,
          evaluatedAt: res.evaluatedAt,
        });
      })
      .catch((err: unknown) => {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        if (!isCurrentSession(session)) return;
        if (err instanceof FeeDiscrepancyError) {
          if (err.kind === 'session' || err.kind === 'stale-session') {
            onSessionInvalid(session, err.correlationId);
            return;
          }
          if (err.kind === 'forbidden') {
            setView({ kind: 'forbidden', correlationId: err.correlationId });
            return;
          }
          setView({
            kind: 'error',
            message: err.message,
            correlationId: err.correlationId,
          });
          return;
        }
        setView({
          kind: 'error',
          message: 'Hệ thống đối chiếu cước phí tạm thời không phản hồi. Vui lòng thử lại sau.',
          correlationId: null,
        });
      });

    return () => {
      ctrl.abort();
    };
  }, [onSessionInvalid, reloadTick, shipmentId, token, validId]);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Link
          href="/reconciliation/audit-dashboard"
          className="text-sm font-medium text-sky-700 underline hover:text-sky-900"
        >
          ← Quay lại bảng kiểm toán
        </Link>
        {validId ? (
          <button
            type="button"
            onClick={handleRetry}
            disabled={view.kind === 'loading'}
            className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-50"
          >
            Kiểm tra lại
          </button>
        ) : null}
      </div>

      {view.kind === 'loading' ? (
        <LoadingPanel label="Đang đối chiếu từng thành phần cước phí và quy tắc VAT..." />
      ) : null}

      {view.kind === 'forbidden' ? (
        <ForbiddenPanel
          message="Tài khoản không có đủ quyền kiểm toán và xem bảng giá hợp đồng."
          correlationId={view.correlationId}
          links={FORBIDDEN_LINKS}
        />
      ) : null}

      {view.kind === 'error' ? (
        <ErrorPanel
          title="Không thể đối chiếu chênh lệch cước phí"
          error={{ message: view.message, correlationId: view.correlationId }}
          onRetry={handleRetry}
        />
      ) : null}

      {view.kind === 'ready' ? (
        <>
          <div
            role="note"
            className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900"
          >
            Kết quả chỉ mang tính nghi ngờ (BR-RATE-01): khoản thu thừa và thu thiếu được cộng tách
            riêng, không bù trừ lẫn nhau (BR-AUD-01).
          </div>

          <section
            aria-labelledby="fee-discrepancy-summary-heading"
            className="space-y-4 rounded-xl border border-slate-200 bg-white p-5 shadow-xs"
          >
            <div className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-200 pb-4">
              <div>
                <h2
                  id="fee-discrepancy-summary-heading"
                  className="text-lg font-semibold text-slate-900"
                >
                  Vận đơn {view.report.tracking_code} ({view.report.carrier_code})
                </h2>
                <p className="mt-1 text-xs text-slate-600">
                  Trạng thái vận đơn:{' '}
                  <span className="font-mono text-slate-800">{view.report.shipment_status}</span> ·
                  Đánh giá lúc: <span className="font-mono text-slate-800">{view.evaluatedAt}</span>
                </p>
              </div>
              <CorrelationId value={view.correlationId} />
            </div>

            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              <div className="rounded-lg border border-rose-200 bg-rose-50 p-4">
                <p className="text-xs font-medium text-rose-800">Nghi ngờ thu thừa (tách riêng)</p>
                <p className="mt-1 text-xl font-semibold text-rose-900">
                  {formatVnd(view.report.suspected_overcharge_vnd)}
                </p>
                <p className="mt-1 text-xs text-rose-800">
                  {view.report.counts.OVERCHARGED} thành phần
                </p>
              </div>

              <div className="rounded-lg border border-sky-200 bg-sky-50 p-4">
                <p className="text-xs font-medium text-sky-800">Nghi ngờ thu thiếu (tách riêng)</p>
                <p className="mt-1 text-xl font-semibold text-sky-900">
                  {formatVnd(view.report.suspected_undercharge_vnd)}
                </p>
                <p className="mt-1 text-xs text-sky-800">
                  {view.report.counts.UNDERCHARGED} thành phần
                </p>
              </div>

              <div className="rounded-lg border border-slate-200 bg-slate-50 p-4">
                <p className="text-xs font-medium text-slate-600">Tổng quan thành phần</p>
                <p className="mt-1 text-sm font-semibold text-slate-900">
                  Khớp: {view.report.counts.MATCHED} · Chưa kiểm chứng:{' '}
                  {view.report.counts.UNVERIFIABLE}
                </p>
                <p className="mt-1 text-xs text-slate-600">
                  Số dòng bảng kê: {view.report.lines.length}
                </p>
              </div>

              <div className="rounded-lg border border-slate-200 bg-slate-50 p-4">
                <p className="text-xs font-medium text-slate-600">Quy tắc thuế GTGT (VAT)</p>
                {view.report.vat_rule.status === 'APPLIED' &&
                view.report.vat_rule.vat_rate_bps !== null ? (
                  <>
                    <p className="mt-1 text-sm font-semibold text-slate-900">
                      Áp dụng {formatVatRate(view.report.vat_rule.vat_rate_bps)}
                    </p>
                    <p className="mt-1 text-xs text-slate-600">
                      {view.report.vat_rule.prices_include_vat
                        ? 'Giá đã gồm VAT'
                        : 'Giá chưa gồm VAT'}{' '}
                      · Làm tròn {view.report.vat_rule.vat_rounding}
                    </p>
                  </>
                ) : (
                  <p className="mt-1 text-sm font-semibold text-amber-900">
                    {view.report.vat_rule.status === 'NO_APPROVED_RATE'
                      ? 'Chưa có bảng giá đã duyệt'
                      : 'Bảng giá bất đồng quy tắc VAT'}
                  </p>
                )}
              </div>
            </div>
          </section>

          {view.report.lines_truncated ? (
            <div
              role="note"
              className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900"
            >
              Vận đơn có hơn 50 dòng bảng kê; màn hình hiển thị 50 dòng đầu tiên theo phiên bản nhập
              và số thứ tự dòng.
            </div>
          ) : null}

          {view.report.lines.length === 0 ? (
            <section className="rounded-xl border border-slate-200 bg-white p-5 text-sm text-slate-600 shadow-xs">
              Chưa có dòng bảng kê ở trạng thái STAGED nào khớp với mã vận đơn này.
            </section>
          ) : (
            <div className="space-y-4">
              {view.report.lines.map((line) => (
                <section
                  key={`${line.import_id}-${line.row_number}`}
                  className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-3">
                    <div>
                      <h3 className="text-sm font-semibold text-slate-900">
                        Bảng kê phiên bản #{line.import_revision} · Dòng #{line.row_number}
                      </h3>
                      <p className="mt-0.5 text-xs text-slate-600">
                        Ngày báo cáo: {line.reported_on ?? '—'} · Cân nặng HVC tính:{' '}
                        {line.charged_weight_g !== null
                          ? `${line.charged_weight_g.toLocaleString('vi-VN')} g`
                          : '—'}{' '}
                        · Cước dự kiến:{' '}
                        <span className="font-mono">{line.expected_fee.status}</span>
                      </p>
                    </div>
                    {line.batch_ref ? (
                      <span className="rounded-md bg-slate-100 px-2.5 py-1 font-mono text-xs text-slate-700">
                        Batch: {line.batch_ref}
                      </span>
                    ) : null}
                  </div>

                  <div className="mt-4 overflow-x-auto rounded-lg border border-slate-200">
                    <table className="min-w-max w-full divide-y divide-slate-200 text-sm">
                      <thead className="bg-slate-50 text-left text-xs font-semibold text-slate-600">
                        <tr>
                          <th className="px-3 py-2">Thành phần phí</th>
                          <th className="px-3 py-2">HVC tính</th>
                          <th className="px-3 py-2">Dự kiến</th>
                          <th className="px-3 py-2">Chênh lệch</th>
                          <th className="px-3 py-2">Kết quả</th>
                          <th className="px-3 py-2">Ghi chú / Lý do</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-200 bg-white">
                        {line.components.map((comp) => (
                          <tr key={comp.component}>
                            <td className="px-3 py-2 font-medium text-slate-900">
                              {COMPONENT_LABELS[comp.component]}
                            </td>
                            <td className="px-3 py-2">
                              {comp.charged_vnd !== null ? formatVnd(comp.charged_vnd) : '—'}
                            </td>
                            <td className="px-3 py-2">
                              {comp.expected_vnd !== null ? formatVnd(comp.expected_vnd) : '—'}
                            </td>
                            <td className="px-3 py-2 font-semibold text-slate-900">
                              {comp.difference_vnd !== null ? formatVnd(comp.difference_vnd) : '—'}
                            </td>
                            <td className="px-3 py-2">
                              <span
                                className={`inline-flex items-center rounded-full border px-2 py-0.5 text-xs font-medium ${OUTCOME_BADGE[comp.outcome].className}`}
                              >
                                {OUTCOME_BADGE[comp.outcome].label}
                              </span>
                            </td>
                            <td className="px-3 py-2 text-xs text-slate-600">
                              {comp.reason ? REASON_LABELS[comp.reason] : '—'}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </section>
              ))}
            </div>
          )}
        </>
      ) : null}
    </div>
  );
}

export function FeeDiscrepancyPanel({ shipmentId }: { shipmentId: string }) {
  return (
    <SessionScreen
      title="Đối chiếu chênh lệch từng thành phần cước phí"
      intro="So sánh cước chính, phụ phí, phí COD, bảo hiểm, hoàn hàng và VAT giữa bảng kê hãng với phí dự kiến (SCR-AUD-01)."
    >
      {(token, onSessionInvalid) => (
        <FeeDiscrepancyContent
          shipmentId={shipmentId}
          token={token}
          onSessionInvalid={onSessionInvalid}
        />
      )}
    </SessionScreen>
  );
}

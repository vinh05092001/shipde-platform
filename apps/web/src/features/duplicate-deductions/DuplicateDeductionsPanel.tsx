'use client';

import type {
  CarrierStatementDeductionFinding,
  CarrierStatementDuplicateDeductions,
} from '@shipde/contracts';
import Link from 'next/link';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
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
import { DuplicateDeductionsError, fetchDuplicateDeductions } from './duplicate-deductions-api';

type FeeComp = CarrierStatementDeductionFinding['fee_component'];
type FindingKind = CarrierStatementDeductionFinding['kind'];

const COMPONENT_LABELS: Record<FeeComp, string> = {
  BASE: 'Cước chính',
  SURCHARGE: 'Phụ phí',
  COD: 'Phí thu hộ COD',
  INSURANCE: 'Phí bảo hiểm',
  RETURN: 'Phí hoàn hàng',
  VAT: 'Thuế GTGT (VAT)',
};

const KIND_BADGE: Record<FindingKind, { label: string; className: string }> = {
  IDENTICAL_LINE: {
    label: 'Lặp nguyên dòng (trùng SHA-256)',
    className: 'bg-rose-50 text-rose-800 border-rose-200',
  },
  SAME_AMOUNT: {
    label: 'Lặp cùng số tiền',
    className: 'bg-amber-50 text-amber-800 border-amber-200',
  },
  DIFFERENT_AMOUNT: {
    label: 'Lặp khác số tiền',
    className: 'bg-sky-50 text-sky-800 border-sky-200',
  },
};

const IMPORT_STATUS_BADGE: Record<
  CarrierStatementDuplicateDeductions['import_status'],
  { label: string; className: string }
> = {
  STAGED: {
    label: 'Đã tiếp nhận (STAGED)',
    className: 'border-emerald-200 bg-emerald-50 text-emerald-800',
  },
  BLOCKED: {
    label: 'Bị chặn (BLOCKED)',
    className: 'border-rose-200 bg-rose-50 text-rose-800',
  },
};

const FORBIDDEN_LINKS = [
  { href: '/reconciliation/carrier-statements', label: 'Về bảng kê hãng vận chuyển' },
  { href: '/dashboard', label: 'Về trang tổng quan' },
];

type ViewState =
  | { kind: 'loading' }
  | { kind: 'forbidden'; correlationId: string | null }
  | { kind: 'error'; message: string; correlationId: string | null }
  | { kind: 'ready'; report: CarrierStatementDuplicateDeductions; correlationId: string };

function DuplicateDeductionsContent({
  importId,
  token,
  onSessionInvalid,
}: {
  importId: string;
  token: string;
  onSessionInvalid: SessionInvalid;
}) {
  const validId = isUuid(importId);
  const [view, setView] = useState<ViewState>(() =>
    validId
      ? { kind: 'loading' }
      : {
          kind: 'error',
          message: 'Không tìm thấy bản nhập bảng kê trong phạm vi tài khoản hãng được cấp.',
          correlationId: null,
        }
  );
  const [componentFilter, setComponentFilter] = useState<'ALL' | FeeComp>('ALL');
  const [kindFilter, setKindFilter] = useState<'ALL' | FindingKind>('ALL');
  const [reloadTick, setReloadTick] = useState(0);
  const abortRef = useRef<AbortController | null>(null);

  const handleRetry = useCallback(() => {
    if (!validId) return;
    setView({ kind: 'loading' });
    setReloadTick((n) => n + 1);
  }, [validId]);

  useEffect(() => {
    if (!validId) return;
    abortRef.current?.abort();
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    const session = beginLedgerSession(token);
    const tick = reloadTick;

    fetchDuplicateDeductions(importId, ctrl.signal)
      .then((res) => {
        if (tick !== reloadTick || !isCurrentSession(session)) return;
        setView({
          kind: 'ready',
          report: res.report,
          correlationId: res.correlationId,
        });
      })
      .catch((err: unknown) => {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        if (!isCurrentSession(session)) return;
        if (err instanceof DuplicateDeductionsError) {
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
          message: 'Hệ thống kiểm toán khấu trừ lặp tạm thời không phản hồi. Vui lòng thử lại sau.',
          correlationId: null,
        });
      });

    return () => {
      ctrl.abort();
    };
  }, [importId, onSessionInvalid, reloadTick, token, validId]);

  const filteredFindings = useMemo(() => {
    if (view.kind !== 'ready') return [];
    return view.report.findings.filter((item) => {
      if (componentFilter !== 'ALL' && item.fee_component !== componentFilter) return false;
      if (kindFilter !== 'ALL' && item.kind !== kindFilter) return false;
      return true;
    });
  }, [componentFilter, kindFilter, view]);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Link
          href="/reconciliation/carrier-statements"
          className="text-sm font-medium text-sky-700 underline hover:text-sky-900"
        >
          ← Quay lại danh sách bảng kê hãng
        </Link>
        {validId ? (
          <button
            type="button"
            onClick={handleRetry}
            disabled={view.kind === 'loading'}
            className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-50"
          >
            Quét lại bảng kê
          </button>
        ) : null}
      </div>

      {view.kind === 'loading' ? (
        <LoadingPanel label="Đang rà soát sổ dòng bảng kê để phát hiện khấu trừ lặp..." />
      ) : null}

      {view.kind === 'forbidden' ? (
        <ForbiddenPanel
          message="Vai trò của bạn chưa được cấp quyền chạy và xem kiểm toán khấu trừ lặp."
          correlationId={view.correlationId}
          links={FORBIDDEN_LINKS}
        />
      ) : null}

      {view.kind === 'error' ? (
        validId ? (
          <ErrorPanel
            title="Không thể tải kết quả phát hiện khấu trừ lặp"
            error={{ message: view.message, correlationId: view.correlationId }}
            onRetry={handleRetry}
          />
        ) : (
          <section role="alert" data-testid="state-error" className="modern-card space-y-3 p-6">
            <h2 className="font-semibold">Không tìm thấy bản nhập bảng kê</h2>
            <p className="text-sm text-(--text-secondary)">{view.message}</p>
            <Link href="/reconciliation/carrier-statements" className="btn-secondary inline-flex">
              Về danh sách bảng kê hãng
            </Link>
          </section>
        )
      ) : null}

      {view.kind === 'ready' ? (
        <>
          <div
            role="note"
            className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900"
          >
            Sổ dòng bảng kê gốc được giữ nguyên vẹn; các phát hiện khấu trừ lặp chỉ là nghi ngờ cần
            kế toán rà soát, không tự động tạo khiếu nại.
          </div>

          <section
            aria-labelledby="dup-deduction-summary-heading"
            className="space-y-4 rounded-xl border border-slate-200 bg-white p-5 shadow-xs"
          >
            <div className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-200 pb-4">
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <h2
                    id="dup-deduction-summary-heading"
                    className="text-lg font-semibold text-slate-900"
                  >
                    Bản nhập phiên bản #{view.report.revision}
                  </h2>
                  <span
                    className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-medium ${IMPORT_STATUS_BADGE[view.report.import_status].className}`}
                  >
                    {IMPORT_STATUS_BADGE[view.report.import_status].label}
                  </span>
                  <span className="rounded-full border border-slate-200 bg-slate-100 px-2.5 py-0.5 font-mono text-xs text-slate-700">
                    Quy tắc v{view.report.rule_version}
                  </span>
                </div>
                <p className="mt-1 text-xs text-slate-600">
                  Mã bản nhập:{' '}
                  <span className="font-mono text-slate-800">{view.report.import_id}</span>
                </p>
              </div>
              <CorrelationId value={view.correlationId} />
            </div>

            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              <div
                className={`rounded-lg border p-4 ${
                  view.report.finding_count > 0
                    ? 'border-rose-200 bg-rose-50'
                    : 'border-emerald-200 bg-emerald-50'
                }`}
              >
                <p
                  className={`text-xs font-medium ${
                    view.report.finding_count > 0 ? 'text-rose-800' : 'text-emerald-800'
                  }`}
                >
                  Tổng nghi ngờ khấu trừ lặp
                </p>
                <p
                  className={`mt-1 text-xl font-semibold tabular-nums ${
                    view.report.finding_count > 0 ? 'text-rose-900' : 'text-emerald-900'
                  }`}
                >
                  {formatVnd(view.report.suspected_repeat_total_vnd)}
                </p>
                <p
                  className={`mt-1 text-xs tabular-nums ${
                    view.report.finding_count > 0 ? 'text-rose-800' : 'text-emerald-800'
                  }`}
                >
                  {view.report.finding_count} phát hiện
                </p>
              </div>

              <div className="rounded-lg border border-slate-200 bg-slate-50 p-4">
                <p className="text-xs font-medium text-slate-600">Tổng số dòng bảng kê</p>
                <p className="mt-1 text-xl font-semibold text-slate-900 tabular-nums">
                  {view.report.line_count.toLocaleString('vi-VN')}
                </p>
              </div>

              <div className="rounded-lg border border-slate-200 bg-slate-50 p-4">
                <p className="text-xs font-medium text-slate-600">Dòng hợp lệ đã quét</p>
                <p className="mt-1 text-xl font-semibold text-slate-900 tabular-nums">
                  {view.report.scanned_line_count.toLocaleString('vi-VN')}
                </p>
              </div>

              <div className="rounded-lg border border-slate-200 bg-slate-50 p-4">
                <p className="text-xs font-medium text-slate-600">Dòng lỗi bị loại trừ</p>
                <p className="mt-1 text-xl font-semibold text-slate-900 tabular-nums">
                  {view.report.excluded_line_count.toLocaleString('vi-VN')}
                </p>
              </div>
            </div>
          </section>

          {view.report.findings_truncated ? (
            <div
              role="note"
              className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900"
            >
              Bảng kê có hơn 200 phát hiện khấu trừ lặp; màn hình hiển thị 200 phát hiện đầu tiên.
              Tổng số phát hiện và tổng tiền nghi ngờ ở trên vẫn tính đủ toàn bộ bảng kê.
            </div>
          ) : null}

          {view.report.finding_count === 0 ? (
            <section className="rounded-xl border border-slate-200 bg-white p-5 text-sm text-slate-600 shadow-xs">
              Không phát hiện khoản khấu trừ lặp bất thường nào trong bảng kê này.
            </section>
          ) : (
            <section className="space-y-4">
              <div className="flex flex-wrap items-center gap-4 rounded-xl border border-slate-200 bg-white p-4 shadow-xs">
                <div>
                  <label
                    htmlFor="dup-component-filter"
                    className="block text-xs font-medium text-slate-600"
                  >
                    Thành phần phí
                  </label>
                  <select
                    id="dup-component-filter"
                    value={componentFilter}
                    onChange={(e) => setComponentFilter(e.target.value as 'ALL' | FeeComp)}
                    className="mt-1 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-900"
                  >
                    <option value="ALL">Tất cả thành phần</option>
                    <option value="BASE">Cước chính</option>
                    <option value="SURCHARGE">Phụ phí</option>
                    <option value="COD">Phí thu hộ COD</option>
                    <option value="INSURANCE">Phí bảo hiểm</option>
                    <option value="RETURN">Phí hoàn hàng</option>
                    <option value="VAT">Thuế GTGT (VAT)</option>
                  </select>
                </div>

                <div>
                  <label
                    htmlFor="dup-kind-filter"
                    className="block text-xs font-medium text-slate-600"
                  >
                    Phân loại lặp
                  </label>
                  <select
                    id="dup-kind-filter"
                    value={kindFilter}
                    onChange={(e) => setKindFilter(e.target.value as 'ALL' | FindingKind)}
                    className="mt-1 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-900"
                  >
                    <option value="ALL">Tất cả phân loại</option>
                    <option value="IDENTICAL_LINE">Lặp nguyên dòng (trùng SHA-256)</option>
                    <option value="SAME_AMOUNT">Lặp cùng số tiền</option>
                    <option value="DIFFERENT_AMOUNT">Lặp khác số tiền</option>
                  </select>
                </div>

                <p className="ml-auto text-xs text-slate-600 tabular-nums">
                  Hiển thị {filteredFindings.length} / {view.report.findings.length} phát hiện
                </p>
              </div>

              {filteredFindings.length === 0 ? (
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white p-5 text-sm text-slate-600 shadow-xs">
                  <p>Không có phát hiện nào khớp với bộ lọc đang chọn.</p>
                  <button
                    type="button"
                    onClick={() => {
                      setComponentFilter('ALL');
                      setKindFilter('ALL');
                    }}
                    className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-800 hover:bg-slate-50"
                  >
                    Xóa bộ lọc
                  </button>
                </div>
              ) : (
                filteredFindings.map((finding) => (
                  <article
                    key={`${finding.waybill}-${finding.fee_component}`}
                    className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-200 pb-3">
                      <div>
                        <div className="flex flex-wrap items-center gap-2">
                          <h3 className="text-base font-semibold text-slate-900">
                            <span className="font-mono">{finding.waybill}</span> ·{' '}
                            {COMPONENT_LABELS[finding.fee_component]}
                          </h3>
                          <span
                            className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-medium ${KIND_BADGE[finding.kind].className}`}
                          >
                            {KIND_BADGE[finding.kind].label}
                          </span>
                        </div>
                        <p className="mt-1 text-xs text-slate-600 tabular-nums">
                          Số lần xuất hiện: {finding.occurrence_count} · Tổng HVC thu:{' '}
                          <span className="font-semibold text-slate-900 tabular-nums">
                            {formatVnd(finding.charged_total_vnd)}
                          </span>
                        </p>
                      </div>
                      <div className="text-right">
                        <p className="text-xs text-slate-600">Nghi ngờ thu lặp</p>
                        <p className="text-base font-semibold text-rose-800 tabular-nums">
                          {formatVnd(finding.suspected_repeat_vnd)}
                        </p>
                      </div>
                    </div>

                    {finding.entries_truncated ? (
                      <p className="mt-3 text-xs text-amber-800">
                        Chỉ hiển thị 20 dòng đầu tiên trong sổ dòng; số lần xuất hiện và tổng tiền
                        vẫn tính trên toàn bộ {finding.occurrence_count} dòng.
                      </p>
                    ) : null}

                    <div
                      role="region"
                      tabIndex={0}
                      aria-label={`Sổ dòng bảng kê của vận đơn ${finding.waybill} - ${COMPONENT_LABELS[finding.fee_component]}`}
                      className="mt-3 overflow-x-auto rounded-lg border border-slate-200 focus:outline-none focus:ring-2 focus:ring-(--primary)"
                    >
                      <table className="min-w-max w-full divide-y divide-slate-200 text-sm">
                        <thead className="bg-slate-50 text-left text-xs font-semibold text-slate-600">
                          <tr>
                            <th className="px-3 py-2">Dòng #</th>
                            <th className="px-3 py-2">Lần xuất hiện</th>
                            <th className="px-3 py-2">Số tiền</th>
                            <th className="px-3 py-2">Mã đợt (Batch)</th>
                            <th className="px-3 py-2">Ngày báo cáo</th>
                            <th className="px-3 py-2">Băm dòng gốc (SHA-256)</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-200 bg-white">
                          {finding.entries.map((entry) => (
                            <tr key={entry.line_id}>
                              <td className="px-3 py-2 font-mono text-xs text-slate-900">
                                #{entry.row_number}
                              </td>
                              <td className="px-3 py-2">
                                <span
                                  className={`inline-flex items-center rounded-full border px-2 py-0.5 text-xs font-medium ${
                                    entry.occurrence === 'FIRST'
                                      ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                                      : 'border-rose-200 bg-rose-50 text-rose-800'
                                  }`}
                                >
                                  {entry.occurrence === 'FIRST'
                                    ? 'Lần đầu (kỳ vọng)'
                                    : 'Nghi ngờ lặp'}
                                </span>
                              </td>
                              <td className="px-3 py-2 font-semibold text-slate-900 tabular-nums">
                                {formatVnd(entry.amount_vnd)}
                              </td>
                              <td className="px-3 py-2 font-mono text-xs text-slate-700">
                                {entry.batch_ref ?? '—'}
                              </td>
                              <td className="px-3 py-2 font-mono text-xs text-slate-700">
                                {entry.reported_on ?? '—'}
                              </td>
                              <td className="px-3 py-2 font-mono text-xs text-slate-700">
                                {entry.raw_sha256}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </article>
                ))
              )}
            </section>
          )}
        </>
      ) : null}
    </div>
  );
}

export function DuplicateDeductionsPanel({ importId }: { importId: string }) {
  return (
    <SessionScreen
      title="Phát hiện khấu trừ lặp trên bảng kê"
      intro="Giữ nguyên sổ dòng bảng kê hãng và khoanh vùng các khoản phí bị trừ nhiều lần trên cùng mã vận đơn (SCR-AUD-01)."
    >
      {(token, onSessionInvalid) => (
        <DuplicateDeductionsContent
          importId={importId}
          token={token}
          onSessionInvalid={onSessionInvalid}
        />
      )}
    </SessionScreen>
  );
}

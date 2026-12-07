'use client';

import type { CodDrillDown, CodDrillDownMatchStatus } from '@shipde/contracts';
import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  CorrelationId,
  ErrorPanel,
  ForbiddenPanel,
  LoadingPanel,
} from '@/components/notifications/StatePanels';
import { isUuid } from '@/features/cod-ledger/cod-ledger-api';
import {
  CARRIER_LABEL,
  formatTimestamp,
  STATE_BADGE,
  STATE_HINT,
} from '@/features/cod-ledger/labels';
import { type SessionInvalid, SessionScreen } from '@/features/cod-ledger/SessionScreen';
import { beginLedgerSession, isCurrentSession } from '@/features/cod-ledger/session-end';
import { formatVnd } from '@/features/finding-cases/case-labels';
import { CodDrillDownError, fetchCodLedgerDrillDown } from './cod-drill-down-api';

const MATCH_STATUS_LABEL: Record<CodDrillDownMatchStatus, { label: string; className: string }> = {
  MATCHED_EXACT: {
    label: 'Khớp chính xác',
    className: 'bg-emerald-50 text-emerald-800 border-emerald-200',
  },
  MATCHED_FUZZY: {
    label: 'Khớp mờ (loại trừ)',
    className: 'bg-amber-50 text-amber-800 border-amber-200',
  },
  AMBIGUOUS: {
    label: 'Mơ hồ (loại trừ)',
    className: 'bg-rose-50 text-rose-800 border-rose-200',
  },
  UNMATCHED: {
    label: 'Chưa khớp (loại trừ)',
    className: 'bg-slate-100 text-slate-700 border-slate-300',
  },
};

const FORBIDDEN_LINKS = [
  { href: '/reconciliation/cod-ledger', label: 'Về sổ COD' },
  { href: '/dashboard', label: 'Về trang tổng quan' },
];

type ViewState =
  | { kind: 'loading' }
  | { kind: 'forbidden'; correlationId: string | null }
  | { kind: 'error'; message: string; correlationId: string | null }
  | { kind: 'ready'; drillDown: CodDrillDown; correlationId: string };

function CodDrillDownContent({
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
          message: 'Không tìm thấy dòng sổ COD tương ứng với vận đơn này trong phạm vi được phép.',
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

    fetchCodLedgerDrillDown(shipmentId, ctrl.signal)
      .then((res) => {
        if (tick !== reloadTick || !isCurrentSession(session)) return;
        setView({
          kind: 'ready',
          drillDown: res.drillDown,
          correlationId: res.correlationId,
        });
      })
      .catch((err: unknown) => {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        if (!isCurrentSession(session)) return;
        if (err instanceof CodDrillDownError) {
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
          message: 'Hệ thống đối soát tạm thời không phản hồi. Vui lòng thử lại sau.',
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
          href="/reconciliation/cod-ledger"
          className="text-sm font-medium text-sky-700 underline hover:text-sky-900"
        >
          ← Quay lại sổ đối soát COD
        </Link>
        {validId ? (
          <button
            type="button"
            onClick={handleRetry}
            disabled={view.kind === 'loading'}
            className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-50"
          >
            Tải lại dữ liệu nguồn
          </button>
        ) : null}
      </div>

      {view.kind === 'loading' ? (
        <LoadingPanel label="Đang tải chi tiết truy xuất nguồn và bằng chứng tệp bảng kê..." />
      ) : null}

      {view.kind === 'forbidden' ? (
        <ForbiddenPanel
          message="Vai trò của bạn chưa được cấp quyền xem chi tiết truy xuất nguồn sổ COD."
          correlationId={view.correlationId}
          links={FORBIDDEN_LINKS}
        />
      ) : null}

      {view.kind === 'error' ? (
        <ErrorPanel
          title="Không thể tải chi tiết truy xuất nguồn sổ COD"
          error={{ message: view.message, correlationId: view.correlationId }}
          onRetry={handleRetry}
        />
      ) : null}

      {view.kind === 'ready' ? (
        <>
          <section
            aria-labelledby="cod-drilldown-summary-heading"
            className="space-y-4 rounded-xl border border-slate-200 bg-white p-5 shadow-xs"
          >
            <div className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-200 pb-4">
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <h2
                    id="cod-drilldown-summary-heading"
                    className="text-lg font-semibold text-slate-900"
                  >
                    {view.drillDown.summary.tracking_code} · Đơn {view.drillDown.summary.order_code}
                  </h2>
                  <span className={STATE_BADGE[view.drillDown.summary.state].className}>
                    {STATE_BADGE[view.drillDown.summary.state].label}
                  </span>
                </div>
                <p className="mt-1 text-sm text-slate-600">
                  {STATE_HINT[view.drillDown.summary.state]}
                </p>
                <p className="mt-1 text-xs text-slate-600">
                  HVC: {CARRIER_LABEL[view.drillDown.summary.carrier_code]} · Giao thành công:{' '}
                  {formatTimestamp(view.drillDown.summary.delivered_at)}
                </p>
              </div>
              <CorrelationId value={view.correlationId} />
            </div>

            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-4">
                <p className="text-xs font-medium text-slate-600">COD dự kiến</p>
                <p className="mt-1 text-lg font-semibold text-slate-900">
                  {formatVnd(view.drillDown.summary.expected_cod_vnd)}
                </p>
              </div>
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-4">
                <p className="text-xs font-medium text-slate-600">HVC báo thu</p>
                <p className="mt-1 text-lg font-semibold text-slate-900">
                  {view.drillDown.summary.carrier_reported_cod_vnd !== null
                    ? formatVnd(view.drillDown.summary.carrier_reported_cod_vnd)
                    : '—'}
                </p>
              </div>
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-4">
                <p className="text-xs font-medium text-slate-600">Chênh lệch (Báo − Dự kiến)</p>
                <p className="mt-1 text-lg font-semibold text-slate-900">
                  {view.drillDown.summary.difference_vnd !== null
                    ? formatVnd(view.drillDown.summary.difference_vnd)
                    : '—'}
                </p>
              </div>
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-4">
                <p className="text-xs font-medium text-slate-600">Quy tắc áp dụng</p>
                <p className="mt-1 font-mono text-sm font-semibold text-slate-900">
                  {view.drillDown.rule.rule_id}
                </p>
                <p className="mt-1 text-xs text-slate-600">
                  Tính vào tổng: {view.drillDown.rule.counted_row_count} dòng (
                  {view.drillDown.rule.counted_match_status}) · Loại trừ:{' '}
                  {view.drillDown.rule.excluded_row_count} dòng
                </p>
              </div>
            </div>
          </section>

          {view.drillDown.source_rows_truncated ? (
            <div
              role="note"
              className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900"
            >
              Vận đơn có hơn 200 dòng bảng kê liên kết; bảng dưới hiển thị 200 dòng cũ nhất đầu
              tiên. Số tổng hợp và bộ đếm quy tắc ở trên vẫn tính trên toàn bộ các dòng liên kết.
            </div>
          ) : null}

          <section
            aria-labelledby="cod-drilldown-rows-heading"
            className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2
                id="cod-drilldown-rows-heading"
                className="text-base font-semibold text-slate-900"
              >
                Dòng bảng kê nguồn & bằng chứng tệp nhập ({view.drillDown.source_rows.length})
              </h2>
              <p className="text-xs text-slate-600">
                Chỉ hiển thị siêu dữ liệu đối soát và mã băm SHA-256; không trả payload thô hay
                đường dẫn lưu trữ.
              </p>
            </div>

            {view.drillDown.source_rows.length === 0 ? (
              <p className="mt-4 text-sm text-slate-600">
                Chưa có dòng bảng kê nào của cửa hàng được liên kết với vận đơn này.
              </p>
            ) : (
              <div
                role="region"
                aria-label="Bảng đối chiếu dòng nguồn COD"
                tabIndex={0}
                className="mt-4 overflow-x-auto rounded-lg border border-slate-200 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--border-focus)"
              >
                <table className="min-w-max w-full divide-y divide-slate-200 text-sm">
                  <thead className="bg-slate-50 text-left text-xs font-semibold text-slate-600">
                    <tr>
                      <th className="px-3 py-2">Dòng #</th>
                      <th className="px-3 py-2">Trạng thái khớp</th>
                      <th className="px-3 py-2">Vai trò tính tổng</th>
                      <th className="px-3 py-2">COD trên dòng</th>
                      <th className="px-3 py-2">Loại dòng / Ngày trả</th>
                      <th className="px-3 py-2">Kỳ bảng kê & trạng thái</th>
                      <th className="px-3 py-2">Băm tệp nguồn (SHA-256)</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 bg-white">
                    {view.drillDown.source_rows.map((row) => (
                      <tr key={row.statement_row_id}>
                        <td className="px-3 py-2 font-mono text-xs text-slate-900">
                          #{row.line_number}
                        </td>
                        <td className="px-3 py-2">
                          <span
                            className={`inline-flex items-center rounded-full border px-2 py-0.5 text-xs font-medium ${MATCH_STATUS_LABEL[row.match_status].className}`}
                          >
                            {MATCH_STATUS_LABEL[row.match_status].label}
                          </span>
                        </td>
                        <td className="px-3 py-2 text-xs text-slate-800">
                          {row.counted ? 'Đã tính vào tổng' : 'Loại trừ (chỉ lưu bằng chứng)'}
                        </td>
                        <td className="px-3 py-2 font-semibold text-slate-900">
                          {formatVnd(row.cod_collected_vnd)}
                        </td>
                        <td className="px-3 py-2 text-xs text-slate-700">
                          <span className="font-mono">{row.fee_type}</span>
                          <div className="text-slate-600">
                            {row.cod_paid_at ?? 'Chưa có ngày trả'}
                          </div>
                        </td>
                        <td className="px-3 py-2 text-xs text-slate-700">
                          <div className="font-mono">
                            {row.evidence.period_start} → {row.evidence.period_end}
                          </div>
                          <div className="text-slate-600">
                            {row.evidence.statement_status} ·{' '}
                            {formatTimestamp(row.evidence.imported_at)}
                          </div>
                        </td>
                        <td className="px-3 py-2 font-mono text-xs text-slate-700">
                          {row.evidence.file_sha256}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </>
      ) : null}
    </div>
  );
}

export function CodDrillDownPanel({ shipmentId }: { shipmentId: string }) {
  return (
    <SessionScreen
      title="Truy xuất nguồn dòng sổ COD"
      intro="Từ số liệu tổng hợp của vận đơn về đúng dòng bảng kê hãng, quy tắc áp dụng (FEAT-COD-01/D5) và bằng chứng SHA-256 của tệp nhập."
    >
      {(token, onSessionInvalid) => (
        <CodDrillDownContent
          shipmentId={shipmentId}
          token={token}
          onSessionInvalid={onSessionInvalid}
        />
      )}
    </SessionScreen>
  );
}

'use client';

import type { CodCheck, CodResultPage } from '@shipde/contracts';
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
import {
  type CodFindingOutcome,
  CodFindingsError,
  fetchStatementCodFindings,
  runStatementCodCheck,
} from './cod-findings-api';

const OUTCOME_BADGE: Record<CodFindingOutcome, { label: string; className: string }> = {
  MATCHED: { label: 'Khớp COD', className: 'bg-emerald-50 text-emerald-800 border-emerald-200' },
  COD_SHORT: {
    label: 'HVC báo thiếu COD',
    className: 'bg-rose-50 text-rose-800 border-rose-200',
  },
  COD_OVER: {
    label: 'HVC báo thừa COD',
    className: 'bg-amber-50 text-amber-800 border-amber-200',
  },
  NO_SHIPMENT: {
    label: 'Không thấy vận đơn',
    className: 'bg-slate-100 text-slate-700 border-slate-300',
  },
  UNVERIFIABLE: {
    label: 'Chưa kiểm chứng được',
    className: 'bg-sky-50 text-sky-800 border-sky-200',
  },
};

const FORBIDDEN_LINKS = [
  { href: '/reconciliation/carrier-statements', label: 'Về bảng kê hãng vận chuyển' },
  { href: '/dashboard', label: 'Về trang tổng quan' },
];

type ViewState =
  | { kind: 'loading' }
  | { kind: 'not-run'; correlationId: string | null }
  | { kind: 'forbidden'; correlationId: string | null }
  | { kind: 'error'; message: string; correlationId: string | null }
  | { kind: 'ready'; page: CodResultPage; correlationId: string };

function CodFindingsContent({
  importId,
  token,
  onSessionInvalid,
}: {
  importId: string;
  token: string;
  onSessionInvalid: SessionInvalid;
}) {
  const validId = isUuid(importId);
  const [outcomeFilter, setOutcomeFilter] = useState<'ALL' | CodFindingOutcome>('ALL');
  const [cursor, setCursor] = useState<string | null>(null);
  const [reloadTick, setReloadTick] = useState(0);
  const [view, setView] = useState<ViewState>(() =>
    validId
      ? { kind: 'loading' }
      : {
          kind: 'error',
          message: 'Không tìm thấy bản nhập bảng kê trong phạm vi tài khoản hãng được cấp.',
          correlationId: null,
        }
  );
  const [summary, setSummary] = useState<{ check: CodCheck; created: boolean } | null>(null);
  const [runningCheck, setRunningCheck] = useState(false);
  const [actionError, setActionError] = useState<{
    message: string;
    correlationId: string | null;
  } | null>(null);

  const abortRef = useRef<AbortController | null>(null);

  const reloadList = useCallback(
    (nextOutcome?: 'ALL' | CodFindingOutcome, nextCursor?: string | null) => {
      setView({ kind: 'loading' });
      if (nextOutcome !== undefined) setOutcomeFilter(nextOutcome);
      if (nextCursor !== undefined) setCursor(nextCursor);
      setReloadTick((n) => n + 1);
    },
    []
  );

  useEffect(() => {
    if (!validId) return;
    abortRef.current?.abort();
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    const session = beginLedgerSession(token);
    const tick = reloadTick;

    fetchStatementCodFindings(
      importId,
      {
        outcome: outcomeFilter === 'ALL' ? null : outcomeFilter,
        limit: 50,
        cursor,
      },
      ctrl.signal
    )
      .then((res) => {
        if (tick !== reloadTick || !isCurrentSession(session)) return;
        setView({
          kind: 'ready',
          page: res.page,
          correlationId: res.correlationId,
        });
      })
      .catch((err: unknown) => {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        if (!isCurrentSession(session)) return;
        if (err instanceof CodFindingsError) {
          if (err.kind === 'session' || err.kind === 'stale-session') {
            onSessionInvalid(session, err.correlationId);
            return;
          }
          if (err.kind === 'check-not-run') {
            setView({ kind: 'not-run', correlationId: err.correlationId });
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
          message: 'Hệ thống đối chiếu COD tạm thời không phản hồi. Vui lòng thử lại sau.',
          correlationId: null,
        });
      });

    return () => {
      ctrl.abort();
    };
  }, [cursor, importId, onSessionInvalid, outcomeFilter, reloadTick, token, validId]);

  const handleRunCheck = useCallback(async () => {
    setActionError(null);
    const session = beginLedgerSession(token);
    setRunningCheck(true);
    try {
      const res = await runStatementCodCheck(importId);
      if (!isCurrentSession(session)) return;
      setSummary({ check: res.check, created: res.created });
      reloadList(outcomeFilter, null);
    } catch (err) {
      if (!isCurrentSession(session)) return;
      if (err instanceof CodFindingsError) {
        if (err.kind === 'session' || err.kind === 'stale-session') {
          onSessionInvalid(session, err.correlationId);
          return;
        }
        setActionError({ message: err.message, correlationId: err.correlationId });
        return;
      }
      setActionError({
        message: 'Không thể chạy kiểm tra đối chiếu COD.',
        correlationId: null,
      });
    } finally {
      setRunningCheck(false);
    }
  }, [importId, onSessionInvalid, outcomeFilter, reloadList, token]);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Link
          href="/reconciliation/carrier-statements"
          className="text-sm font-medium text-sky-700 underline hover:text-sky-900"
        >
          ← Quay lại bảng kê hãng vận chuyển
        </Link>
        {validId ? (
          <button
            type="button"
            disabled={runningCheck}
            onClick={() => {
              void handleRunCheck();
            }}
            className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-50"
          >
            {summary ? 'Xem lại tóm tắt kiểm tra' : 'Chạy / tải tóm tắt kiểm tra COD'}
          </button>
        ) : null}
      </div>

      <div
        role="note"
        className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900"
      >
        Số tiền chênh lệch COD chỉ mang tính nghi ngờ (suspected), chưa phải số tiền đã xác minh hay
        chấp nhận bồi hoàn.
      </div>

      {actionError ? (
        <div
          role="alert"
          className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-900"
        >
          <p className="font-medium">{actionError.message}</p>
          {actionError.correlationId ? (
            <div className="mt-1">
              <CorrelationId value={actionError.correlationId} />
            </div>
          ) : null}
        </div>
      ) : null}

      {summary ? (
        <section
          aria-labelledby="cod-check-summary-heading"
          className="space-y-3 rounded-xl border border-slate-200 bg-white p-5 shadow-xs"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 id="cod-check-summary-heading" className="text-base font-semibold text-slate-900">
              Tóm tắt kiểm tra COD ({summary.check.line_count} dòng)
            </h2>
            <span className="rounded-full border border-sky-200 bg-sky-50 px-2.5 py-0.5 text-xs font-medium text-sky-800">
              {summary.created ? 'Mới chạy (201)' : 'Bản lưu bất biến (200)'}
            </span>
          </div>
          <div className="grid gap-3 sm:grid-cols-5">
            <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-center">
              <p className="text-xs text-emerald-800">Khớp</p>
              <p className="text-lg font-semibold text-emerald-900">
                {summary.check.counts.MATCHED}
              </p>
            </div>
            <div className="rounded-lg border border-rose-200 bg-rose-50 p-3 text-center">
              <p className="text-xs text-rose-800">Báo thiếu</p>
              <p className="text-lg font-semibold text-rose-900">
                {summary.check.counts.COD_SHORT}
              </p>
            </div>
            <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-center">
              <p className="text-xs text-amber-800">Báo thừa</p>
              <p className="text-lg font-semibold text-amber-900">
                {summary.check.counts.COD_OVER}
              </p>
            </div>
            <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-center">
              <p className="text-xs text-slate-600">Không vận đơn</p>
              <p className="text-lg font-semibold text-slate-900">
                {summary.check.counts.NO_SHIPMENT}
              </p>
            </div>
            <div className="rounded-lg border border-sky-200 bg-sky-50 p-3 text-center">
              <p className="text-xs text-sky-800">Chưa kiểm chứng</p>
              <p className="text-lg font-semibold text-sky-900">
                {summary.check.counts.UNVERIFIABLE}
              </p>
            </div>
          </div>
        </section>
      ) : null}

      {view.kind === 'loading' ? (
        <LoadingPanel label="Đang tải kết quả đối chiếu COD của bảng kê..." />
      ) : null}

      {view.kind === 'not-run' ? (
        <section className="space-y-3 rounded-xl border border-slate-200 bg-white p-6 shadow-xs">
          <h2 className="text-base font-semibold text-slate-900">
            Bảng kê chưa được chạy kiểm tra COD
          </h2>
          <p className="text-sm text-slate-600">
            Nhấn nút bên dưới để chạy kiểm tra COD một lần cho bản nhập STAGED này; kết quả được lưu
            bất biến theo từng dòng bảng kê.
          </p>
          {view.correlationId ? <CorrelationId value={view.correlationId} /> : null}
          <button
            type="button"
            disabled={runningCheck}
            onClick={() => {
              void handleRunCheck();
            }}
            className="rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50"
          >
            Chạy kiểm tra COD lần đầu
          </button>
        </section>
      ) : null}

      {view.kind === 'forbidden' ? (
        <ForbiddenPanel
          message="Tài khoản không có đủ quyền hoặc có vận đơn trong bảng kê nằm ngoài phạm vi chi nhánh/kho được cấp."
          correlationId={view.correlationId}
          links={FORBIDDEN_LINKS}
        />
      ) : null}

      {view.kind === 'error' ? (
        <ErrorPanel
          title="Không thể tải kết quả đối chiếu COD"
          error={{ message: view.message, correlationId: view.correlationId }}
          onRetry={() => reloadList(outcomeFilter, cursor)}
        />
      ) : null}

      {view.kind === 'ready' ? (
        <section className="space-y-4 rounded-xl border border-slate-200 bg-white p-5 shadow-xs">
          <div className="flex flex-wrap items-end justify-between gap-4 border-b border-slate-200 pb-4">
            <div>
              <h2 className="text-base font-semibold text-slate-900">
                Danh sách kết quả đối chiếu COD theo từng dòng ({view.page.items.length})
              </h2>
              <div className="mt-1">
                <CorrelationId value={view.correlationId} />
              </div>
            </div>

            <div>
              <label
                htmlFor="cod-outcome-filter"
                className="block text-xs font-medium text-slate-600"
              >
                Lọc theo kết quả
              </label>
              <select
                id="cod-outcome-filter"
                value={outcomeFilter}
                onChange={(e) => {
                  const next = e.target.value as 'ALL' | CodFindingOutcome;
                  reloadList(next, null);
                }}
                className="mt-1 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-900"
              >
                <option value="ALL">Tất cả kết quả</option>
                <option value="COD_SHORT">HVC báo thiếu COD</option>
                <option value="COD_OVER">HVC báo thừa COD</option>
                <option value="MATCHED">Khớp COD</option>
                <option value="NO_SHIPMENT">Không thấy vận đơn</option>
                <option value="UNVERIFIABLE">Chưa kiểm chứng được</option>
              </select>
            </div>
          </div>

          {view.page.items.length === 0 ? (
            <p className="text-sm text-slate-600">Không có dòng nào phù hợp bộ lọc hiện tại.</p>
          ) : (
            <div
              role="region"
              aria-label="Bảng kết quả đối chiếu COD"
              tabIndex={0}
              className="overflow-x-auto rounded-lg border border-slate-200 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--border-focus)"
            >
              <table className="min-w-max w-full divide-y divide-slate-200 text-sm">
                <thead className="bg-slate-50 text-left text-xs font-semibold text-slate-600">
                  <tr>
                    <th className="px-3 py-2">Dòng #</th>
                    <th className="px-3 py-2">Mã vận đơn</th>
                    <th className="px-3 py-2">Trạng thái vận đơn</th>
                    <th className="px-3 py-2">Kết quả</th>
                    <th className="px-3 py-2">COD HVC báo</th>
                    <th className="px-3 py-2">COD dự kiến</th>
                    <th className="px-3 py-2">Chênh lệch</th>
                    <th className="px-3 py-2">Nghi ngờ</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 bg-white">
                  {view.page.items.map((item) => (
                    <tr key={`${item.row_number}-${item.waybill}`}>
                      <td className="px-3 py-2 font-mono text-xs text-slate-900">
                        #{item.row_number}
                      </td>
                      <td className="px-3 py-2 font-medium text-slate-900">{item.waybill}</td>
                      <td className="px-3 py-2 font-mono text-xs text-slate-700">
                        {item.shipment_status ?? '—'}
                      </td>
                      <td className="px-3 py-2">
                        <span
                          className={`inline-flex items-center rounded-full border px-2 py-0.5 text-xs font-medium ${OUTCOME_BADGE[item.outcome].className}`}
                        >
                          {OUTCOME_BADGE[item.outcome].label}
                        </span>
                      </td>
                      <td className="px-3 py-2">{formatVnd(item.carrier_cod_vnd)}</td>
                      <td className="px-3 py-2">
                        {item.expected_cod_vnd !== null ? formatVnd(item.expected_cod_vnd) : '—'}
                      </td>
                      <td className="px-3 py-2 font-semibold text-slate-900">
                        {item.difference_vnd !== null ? formatVnd(item.difference_vnd) : '—'}
                      </td>
                      <td className="px-3 py-2 font-semibold text-rose-800">
                        {item.suspected_amount_vnd !== null
                          ? formatVnd(item.suspected_amount_vnd)
                          : '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {view.page.next_cursor ? (
            <div className="pt-2">
              <button
                type="button"
                onClick={() => reloadList(outcomeFilter, view.page.next_cursor)}
                className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-medium text-slate-800 hover:bg-slate-50"
              >
                Tải trang tiếp theo
              </button>
            </div>
          ) : null}
        </section>
      ) : null}
    </div>
  );
}

export function CodFindingsPanel({ importId }: { importId: string }) {
  return (
    <SessionScreen
      title="Đối chiếu chênh lệch COD trên bảng kê"
      intro="Chạy đối chiếu COD cho bảng kê STAGED và rà soát từng dòng theo trạng thái khớp, thiếu, thừa hoặc chưa kiểm chứng (SCR-AUD-01)."
    >
      {(token, onSessionInvalid) => (
        <CodFindingsContent importId={importId} token={token} onSessionInvalid={onSessionInvalid} />
      )}
    </SessionScreen>
  );
}

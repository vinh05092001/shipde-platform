'use client';

import type {
  BillingAdjustmentRequest,
  UsageStatement,
  UsageStatementLine,
} from '@shipde/contracts';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Receipt,
  RefreshCw,
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  CorrelationId,
  ErrorPanel,
  ForbiddenPanel,
  LoadingPanel,
} from '@/components/notifications/StatePanels';
import { clientRequestId } from '@/features/cod-ledger/cod-ledger-api';
import type { SessionInvalid } from '@/features/cod-ledger/SessionScreen';
import { beginLedgerSession, isCurrentSession } from '@/features/cod-ledger/session-end';
import { formatVnd } from '@/features/finding-cases/case-labels';
import {
  type AdjustmentFailureKind,
  BillingAdjustmentError,
  currentVietnamPeriod,
  fetchUsageStatement,
  isValidPeriod,
  shiftPeriod,
  submitBillingAdjustment,
  UsageStatementError,
} from './usage-statement-api';

const PAGE_SIZE = 50;

const KIND_LABELS: Record<UsageStatementLine['kind'], string> = {
  CHARGE: 'Tính phí',
  WAIVER: 'Miễn giảm',
  REINSTATEMENT: 'Khôi phục',
};

const REASON_LABELS: Record<UsageStatementLine['reason_code'], string> = {
  FIRST_CONCLUSIVE_AUDIT: 'Đối soát kết luận đầu tiên',
  AUDIT_REVERSED: 'Đảo kết quả đối soát',
  DUPLICATE_WAYBILL: 'Trùng mã vận đơn',
  GOODWILL: 'Hỗ trợ từ Ship Dễ',
  CORRECTION: 'Điều chỉnh nghiệp vụ',
};

const SHOP_REASONS: Array<{
  value: BillingAdjustmentRequest['reason_code'];
  label: string;
}> = [
  { value: 'AUDIT_REVERSED', label: 'Đảo kết quả đối soát (AUDIT_REVERSED)' },
  { value: 'DUPLICATE_WAYBILL', label: 'Trùng mã vận đơn (DUPLICATE_WAYBILL)' },
  { value: 'CORRECTION', label: 'Điều chỉnh nghiệp vụ (CORRECTION)' },
];

type LoadState =
  | { kind: 'loading' }
  | { kind: 'forbidden'; correlationId: string | null }
  | { kind: 'error'; message: string; correlationId: string | null }
  | {
      kind: 'ready';
      statement: UsageStatement;
      page: number;
      pageSize: number;
      total: number;
      correlationId: string | null;
    };

interface AdjustmentDraft {
  billableEventId: string;
  waybill: string;
  kind: BillingAdjustmentRequest['kind'];
  reasonCode: BillingAdjustmentRequest['reason_code'];
}

interface AdjustmentFeedback {
  tone: 'success' | 'warn' | 'error';
  message: string;
  correlationId: string | null;
}

function formatDateTime(iso: string): string {
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return iso;
  return new Intl.DateTimeFormat('vi-VN', {
    dateStyle: 'short',
    timeStyle: 'short',
    timeZone: 'Asia/Ho_Chi_Minh',
  }).format(parsed);
}

function formatMoneyCell(value: number | null): string {
  if (value === null) return 'Chưa áp giá';
  return formatVnd(value);
}

export function UsageStatementPanel({
  token,
  onSessionInvalid,
  initialPeriod,
}: {
  token: string;
  onSessionInvalid: SessionInvalid;
  initialPeriod?: string;
}) {
  const [period, setPeriod] = useState<string>(() =>
    initialPeriod && isValidPeriod(initialPeriod) ? initialPeriod : currentVietnamPeriod()
  );
  const [page, setPage] = useState(1);
  const [reloadNonce, setReloadNonce] = useState(0);
  const [state, setState] = useState<LoadState>({ kind: 'loading' });

  const [draft, setDraft] = useState<AdjustmentDraft | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [feedback, setFeedback] = useState<AdjustmentFeedback | null>(null);

  const adjustKeyRef = useRef<string>(clientRequestId());
  const submittingRef = useRef(false);
  const adjustAbortRef = useRef<AbortController | null>(null);

  useEffect(() => () => adjustAbortRef.current?.abort(), []);

  const triggerReload = useCallback(() => {
    setState({ kind: 'loading' });
    setReloadNonce((n) => n + 1);
  }, []);

  useEffect(() => {
    const session = beginLedgerSession(token);
    const controller = new AbortController();

    fetchUsageStatement(token, { period, page, pageSize: PAGE_SIZE }, controller.signal)
      .then((res) => {
        if (controller.signal.aborted || !isCurrentSession(session)) return;
        setState({
          kind: 'ready',
          statement: res.statement,
          page: res.page,
          pageSize: res.pageSize,
          total: res.total,
          correlationId: res.correlationId,
        });
      })
      .catch((caught: unknown) => {
        if (!isCurrentSession(session)) return;
        if (
          caught instanceof UsageStatementError &&
          (caught.kind === 'session' || caught.kind === 'stale-session')
        ) {
          // A parallel billing read can sign out and abort this response body. Its
          // client fallback ID must not replace the server ID from that first 401.
          onSessionInvalid(session, controller.signal.aborted ? null : caught.correlationId);
          return;
        }
        if (controller.signal.aborted) return;
        if (caught instanceof UsageStatementError && caught.kind === 'forbidden') {
          setState({ kind: 'forbidden', correlationId: caught.correlationId });
          return;
        }
        const err =
          caught instanceof UsageStatementError
            ? caught
            : new UsageStatementError('unavailable', null);
        setState({ kind: 'error', message: err.message, correlationId: err.correlationId });
      });

    return () => controller.abort();
  }, [token, period, page, reloadNonce, onSessionInvalid]);

  const handlePeriodChange = useCallback((nextPeriod: string) => {
    if (!isValidPeriod(nextPeriod)) return;
    setState({ kind: 'loading' });
    setPeriod(nextPeriod);
    setPage(1);
    setFeedback(null);
  }, []);

  const handlePageChange = useCallback((nextPage: number) => {
    setState({ kind: 'loading' });
    setPage(nextPage);
  }, []);

  function openAdjustment(line: UsageStatementLine) {
    adjustKeyRef.current = clientRequestId();
    setFeedback(null);
    setDraft({
      billableEventId: line.billable_event_id,
      waybill: line.waybill,
      kind: line.kind === 'WAIVER' ? 'REINSTATEMENT' : 'WAIVER',
      reasonCode: 'AUDIT_REVERSED',
    });
  }

  async function handleSubmitAdjustment(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!draft || submittingRef.current) return;

    submittingRef.current = true;
    setSubmitting(true);
    setFeedback(null);

    const session = beginLedgerSession(token);
    const controller = new AbortController();
    adjustAbortRef.current = controller;

    try {
      const res = await submitBillingAdjustment(
        token,
        {
          billable_event_id: draft.billableEventId,
          kind: draft.kind,
          reason_code: draft.reasonCode,
        },
        adjustKeyRef.current,
        controller.signal
      );
      if (controller.signal.aborted || !isCurrentSession(session)) return;
      adjustKeyRef.current = clientRequestId();
      setDraft(null);
      setFeedback({
        tone: 'success',
        message: res.replayed
          ? `Yêu cầu điều chỉnh cho vận đơn ${res.adjustment.waybill} đã được ghi nhận trước đó (đơn vị ròng: ${res.adjustment.charge_net_units}).`
          : `Đã ghi nhận ${KIND_LABELS[res.adjustment.kind].toLowerCase()} cho vận đơn ${res.adjustment.waybill} (đơn vị ròng: ${res.adjustment.charge_net_units}).`,
        correlationId: res.correlationId,
      });
      triggerReload();
    } catch (caught: unknown) {
      if (!isCurrentSession(session)) return;
      if (
        caught instanceof BillingAdjustmentError &&
        (caught.kind === 'session' || caught.kind === 'stale-session')
      ) {
        onSessionInvalid(session, caught.correlationId);
        return;
      }
      if (controller.signal.aborted) return;
      const err =
        caught instanceof BillingAdjustmentError
          ? caught
          : new BillingAdjustmentError('unavailable', null);
      const warnKinds: AdjustmentFailureKind[] = [
        'forbidden',
        'not-found',
        'invalid-transition',
        'idempotency-conflict',
        'validation',
      ];
      setFeedback({
        tone: warnKinds.includes(err.kind) ? 'warn' : 'error',
        message: err.message,
        correlationId: err.correlationId,
      });
    } finally {
      if (adjustAbortRef.current === controller) adjustAbortRef.current = null;
      submittingRef.current = false;
      setSubmitting(false);
    }
  }

  return (
    <div className="space-y-6">
      <section
        aria-labelledby="billing-period-heading"
        className="modern-card flex flex-wrap items-end justify-between gap-4 p-4 sm:p-5"
      >
        <div>
          <h2 id="billing-period-heading" className="flex items-center gap-2 font-semibold">
            <Receipt aria-hidden="true" className="h-5 w-5 text-(--status-ok-text)" />
            Kỳ bảng kê sử dụng (giờ Việt Nam UTC+07:00)
          </h2>
          <p className="mt-0.5 text-sm text-(--text-secondary)">
            Mỗi vận đơn chỉ tính phí một lần tại lần đối soát kết luận đầu tiên; mọi miễn giảm hoặc
            khôi phục được ghi thành dòng riêng kèm bằng chứng.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            className="btn-secondary inline-flex items-center gap-1"
            onClick={() => handlePeriodChange(shiftPeriod(period, -1))}
            aria-label="Tháng trước"
          >
            <ChevronLeft aria-hidden="true" className="h-4 w-4" />
            Trước
          </button>
          <label htmlFor="billing-period-input" className="sr-only">
            Chọn kỳ tháng (YYYY-MM)
          </label>
          <input
            id="billing-period-input"
            type="month"
            min="2000-01"
            value={period}
            onChange={(event) => handlePeriodChange(event.target.value)}
            className="rounded-lg border border-(--border-subtle) px-3 py-2 font-mono text-sm focus:border-(--border-focus) focus:outline-none"
          />
          <button
            type="button"
            className="btn-secondary inline-flex items-center gap-1"
            onClick={() => handlePeriodChange(shiftPeriod(period, 1))}
            aria-label="Tháng sau"
          >
            Sau
            <ChevronRight aria-hidden="true" className="h-4 w-4" />
          </button>
          <button
            type="button"
            className="btn-secondary inline-flex items-center gap-1.5"
            onClick={triggerReload}
          >
            <RefreshCw aria-hidden="true" className="h-4 w-4" />
            Tải lại
          </button>
        </div>
      </section>

      {feedback && (
        <section
          role={feedback.tone === 'success' ? 'status' : 'alert'}
          data-testid={`billing-feedback-${feedback.tone}`}
          className={
            feedback.tone === 'success'
              ? 'flex items-start gap-2.5 rounded-xl border border-(--status-ok-border) bg-(--status-ok-bg) p-4 text-sm'
              : feedback.tone === 'warn'
                ? 'flex items-start gap-2.5 rounded-xl border border-(--status-warn-border) bg-(--status-warn-bg) p-4 text-sm'
                : 'flex items-start gap-2.5 rounded-xl border border-(--status-risk-border) bg-(--status-risk-bg) p-4 text-sm'
          }
        >
          {feedback.tone === 'success' ? (
            <CheckCircle2
              aria-hidden="true"
              className="mt-0.5 h-5 w-5 shrink-0 text-(--status-ok-text)"
            />
          ) : (
            <AlertTriangle
              aria-hidden="true"
              className={`mt-0.5 h-5 w-5 shrink-0 ${
                feedback.tone === 'warn' ? 'text-(--status-warn-text)' : 'text-(--status-risk-text)'
              }`}
            />
          )}
          <div className="space-y-1">
            <p className="font-semibold">{feedback.message}</p>
            <CorrelationId value={feedback.correlationId} />
          </div>
        </section>
      )}

      {draft && (
        <form
          onSubmit={handleSubmitAdjustment}
          aria-labelledby="billing-adjust-heading"
          className="modern-card space-y-4 border-(--status-warn-border) p-4 sm:p-5"
        >
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <h2 id="billing-adjust-heading" className="font-semibold">
                Điều chỉnh khoản tính phí cho vận đơn{' '}
                <span className="font-mono">{draft.waybill}</span>
              </h2>
              <p className="mt-0.5 text-sm text-(--text-secondary)">
                Thao tác được ghi nhật ký kiểm toán không thể sửa và bảo vệ bằng khóa chống trùng
                lặp.
              </p>
            </div>
            <button
              type="button"
              className="btn-secondary text-xs"
              disabled={submitting}
              onClick={() => setDraft(null)}
            >
              Đóng
            </button>
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <label htmlFor="adjust-kind" className="block text-sm font-semibold">
                Loại điều chỉnh
              </label>
              <select
                id="adjust-kind"
                value={draft.kind}
                disabled={submitting}
                onChange={(event) => {
                  adjustKeyRef.current = clientRequestId();
                  setDraft({
                    ...draft,
                    kind: event.target.value as BillingAdjustmentRequest['kind'],
                  });
                }}
                className="w-full rounded-lg border border-(--border-subtle) px-3 py-2 text-sm focus:border-(--border-focus) focus:outline-none"
              >
                <option value="WAIVER">Miễn giảm (-1 đơn vị)</option>
                <option value="REINSTATEMENT">Khôi phục tính phí (+1 đơn vị)</option>
              </select>
            </div>

            <div className="space-y-1.5">
              <label htmlFor="adjust-reason" className="block text-sm font-semibold">
                Lý do điều chỉnh
              </label>
              <select
                id="adjust-reason"
                value={draft.reasonCode}
                disabled={submitting}
                onChange={(event) => {
                  adjustKeyRef.current = clientRequestId();
                  setDraft({
                    ...draft,
                    reasonCode: event.target.value as BillingAdjustmentRequest['reason_code'],
                  });
                }}
                className="w-full rounded-lg border border-(--border-subtle) px-3 py-2 text-sm focus:border-(--border-focus) focus:outline-none"
              >
                {SHOP_REASONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="flex flex-wrap justify-end gap-2">
            <button
              type="button"
              className="btn-secondary"
              disabled={submitting}
              onClick={() => setDraft(null)}
            >
              Hủy
            </button>
            <button
              type="submit"
              className="btn-primary"
              disabled={submitting}
              aria-busy={submitting}
            >
              {submitting ? 'Đang ghi nhận…' : 'Xác nhận điều chỉnh'}
            </button>
          </div>
        </form>
      )}

      {state.kind === 'loading' && <LoadingPanel label="Đang tải bảng kê sử dụng…" />}
      {state.kind === 'forbidden' && (
        <ForbiddenPanel
          message="Bảng kê sử dụng thuộc phạm vi toàn cửa hàng. Chỉ Chủ cửa hàng hoặc Kế toán/Tài chính có quyền đối soát toàn cửa hàng mới được truy cập."
          correlationId={state.correlationId}
          links={[{ href: '/settings/shop', label: 'Về cài đặt cửa hàng' }]}
        />
      )}
      {state.kind === 'error' && (
        <ErrorPanel
          title="Không tải được bảng kê sử dụng"
          error={{ message: state.message, correlationId: state.correlationId ?? '' }}
          onRetry={triggerReload}
        />
      )}

      {state.kind === 'ready' && (
        <>
          {state.statement.totals.unpriced_lines > 0 && (
            <section
              role="status"
              data-testid="billing-unpriced-notice"
              className="flex items-start gap-2.5 rounded-xl border border-(--status-warn-border) bg-(--status-warn-bg) p-4 text-sm"
            >
              <AlertTriangle
                aria-hidden="true"
                className="mt-0.5 h-5 w-5 shrink-0 text-(--status-warn-text)"
              />
              <div>
                <p className="font-semibold">
                  Có {state.statement.totals.unpriced_lines} dòng trong kỳ chưa có bảng giá áp dụng.
                </p>
                <p className="mt-0.5 text-(--text-secondary)">
                  Hệ thống không tự ước lượng tổng tiền khi còn dòng chưa được áp bảng giá.
                </p>
              </div>
            </section>
          )}

          <section
            aria-label="Tổng hợp kỳ sử dụng"
            className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5"
          >
            <div className="modern-card p-4">
              <p className="text-xs font-medium text-(--text-secondary)">Vận đơn tính phí</p>
              <p className="mt-1 text-xl font-bold tabular-nums">
                {state.statement.totals.charged_waybills}
              </p>
            </div>
            <div className="modern-card p-4">
              <p className="text-xs font-medium text-(--text-secondary)">Đã miễn giảm</p>
              <p className="mt-1 text-xl font-bold tabular-nums">{state.statement.totals.waived}</p>
            </div>
            <div className="modern-card p-4">
              <p className="text-xs font-medium text-(--text-secondary)">Khôi phục</p>
              <p className="mt-1 text-xl font-bold tabular-nums">
                {state.statement.totals.reinstated}
              </p>
            </div>
            <div className="modern-card p-4">
              <p className="text-xs font-medium text-(--text-secondary)">Đơn vị ròng</p>
              <p className="mt-1 text-xl font-bold tabular-nums">
                {state.statement.totals.net_units}
              </p>
            </div>
            <div className="modern-card p-4">
              <p className="text-xs font-medium text-(--text-secondary)">Tổng tiền kỳ</p>
              <p data-testid="billing-total-amount" className="mt-1 text-xl font-bold tabular-nums">
                {state.statement.totals.amount_vnd !== null
                  ? formatVnd(state.statement.totals.amount_vnd)
                  : 'Chưa áp giá đầy đủ'}
              </p>
            </div>
          </section>

          <section
            aria-labelledby="billing-ledger-heading"
            className="modern-card space-y-4 p-4 sm:p-5"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 id="billing-ledger-heading" className="font-semibold">
                Sổ chi tiết theo vận đơn — Kỳ {state.statement.period} ({state.total} dòng)
              </h2>
              <CorrelationId value={state.correlationId} />
            </div>

            {state.statement.lines.length === 0 ? (
              <p className="text-sm text-(--text-secondary)">
                Không có phát sinh tính phí hoặc điều chỉnh nào trong kỳ {state.statement.period}.
              </p>
            ) : (
              <div className="overflow-x-auto">
                <table
                  aria-labelledby="billing-ledger-heading"
                  className="w-full min-w-max text-sm"
                >
                  <thead className="text-(--text-secondary)">
                    <tr>
                      <th scope="col" className="pb-2 pr-3 text-left">
                        Thời điểm
                      </th>
                      <th scope="col" className="pb-2 px-2 text-left">
                        Loại
                      </th>
                      <th scope="col" className="pb-2 px-2 text-left">
                        Mã vận đơn
                      </th>
                      <th scope="col" className="pb-2 px-2 text-left">
                        Lý do
                      </th>
                      <th scope="col" className="pb-2 px-2 text-left">
                        Bằng chứng đối soát
                      </th>
                      <th scope="col" className="pb-2 px-2 text-right">
                        Đơn vị
                      </th>
                      <th scope="col" className="pb-2 px-2 text-right">
                        Bảng giá & Thành tiền
                      </th>
                      <th scope="col" className="pb-2 pl-2 text-right">
                        Thao tác
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {state.statement.lines.map((line) => (
                      <tr
                        key={`${line.kind}-${line.id}`}
                        className="border-t border-(--border-subtle)"
                      >
                        <td className="py-2.5 pr-3 tabular-nums text-(--text-secondary)">
                          {formatDateTime(line.occurred_at)}
                        </td>
                        <td className="py-2.5 px-2">
                          <span
                            className={`inline-flex rounded-full border px-2 py-0.5 text-xs font-semibold ${
                              line.kind === 'WAIVER'
                                ? 'border-(--status-warn-border) bg-(--status-warn-bg) text-(--status-warn-text)'
                                : 'border-(--status-ok-border) bg-(--status-ok-bg) text-(--status-ok-text)'
                            }`}
                          >
                            {KIND_LABELS[line.kind]}
                          </span>
                        </td>
                        <th scope="row" className="py-2.5 px-2 text-left font-mono font-semibold">
                          {line.waybill}
                        </th>
                        <td className="py-2.5 px-2">{REASON_LABELS[line.reason_code]}</td>
                        <td className="py-2.5 px-2 text-xs text-(--text-secondary)">
                          <div>
                            {line.evidence.line_number !== null
                              ? `Dòng #${line.evidence.line_number}`
                              : 'Dòng gốc không còn tồn tại'}
                          </div>
                          <div className="tabular-nums">
                            Ghi nhận: {formatDateTime(line.evidence.billed_at)}
                          </div>
                        </td>
                        <td className="py-2.5 px-2 text-right font-semibold tabular-nums">
                          {line.units > 0 ? '+1' : '-1'}
                        </td>
                        <td className="py-2.5 px-2 text-right tabular-nums">
                          <div className="font-semibold">{formatMoneyCell(line.amount_vnd)}</div>
                          <div className="text-xs text-(--text-secondary)">
                            {line.price_version ? line.price_version.code : 'Chưa có bảng giá'}
                          </div>
                        </td>
                        <td className="py-2.5 pl-2 text-right">
                          <button
                            type="button"
                            className="btn-secondary text-xs"
                            onClick={() => openAdjustment(line)}
                          >
                            Điều chỉnh
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {state.total > state.pageSize && (
              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-(--border-subtle) pt-3 text-sm">
                <span className="text-(--text-secondary)">
                  Trang {state.page} / {Math.max(1, Math.ceil(state.total / state.pageSize))}
                </span>
                <div className="flex gap-2">
                  <button
                    type="button"
                    className="btn-secondary"
                    disabled={state.page <= 1}
                    onClick={() => handlePageChange(Math.max(1, state.page - 1))}
                  >
                    Trang trước
                  </button>
                  <button
                    type="button"
                    className="btn-secondary"
                    disabled={state.page * state.pageSize >= state.total}
                    onClick={() => handlePageChange(state.page + 1)}
                  >
                    Trang sau
                  </button>
                </div>
              </div>
            )}
          </section>
        </>
      )}
    </div>
  );
}

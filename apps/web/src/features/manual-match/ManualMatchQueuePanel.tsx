'use client';

import type { ManualMatchQueuePage } from '@shipde/contracts';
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
import {
  buildLinkInput,
  buildUnlinkInput,
  fetchManualMatchQueue,
  linkStatementLine,
  ManualMatchError,
  unlinkStatementLineMatch,
} from './manual-match-api';
import { tabsTriggerVariants } from '@/components/ui/tabs';

const SEGMENT_TAB = tabsTriggerVariants({ variant: 'segmented' });

const AUTO_MATCH_STATUS_LABEL = {
  MATCHED: 'Đã khớp',
  NO_MATCH: 'Không tìm thấy vận đơn phù hợp',
  AMBIGUOUS: 'Có nhiều vận đơn phù hợp',
} as const;

const AUTO_MATCH_REASON_LABEL = {
  NO_CANDIDATE: 'Không có vận đơn phù hợp',
  NO_SOURCE_ORDER_ID: 'Thiếu mã đơn nguồn',
  AMBIGUOUS_CANDIDATES: 'Cần xác định vận đơn phù hợp',
} as const;

const FORBIDDEN_LINKS = [
  { href: '/reconciliation/carrier-statements', label: 'Về bảng kê hãng vận chuyển' },
  { href: '/dashboard', label: 'Về trang tổng quan' },
];

type ViewState =
  | { kind: 'loading' }
  | { kind: 'forbidden'; correlationId: string | null }
  | { kind: 'error'; message: string; correlationId: string | null }
  | { kind: 'ready'; page: ManualMatchQueuePage; correlationId: string };

type ActionFeedback =
  | { kind: 'none' }
  | { kind: 'success'; message: string; correlationId: string }
  | { kind: 'error'; message: string; correlationId: string | null };

function ManualMatchQueueContent({
  importId,
  token,
  onSessionInvalid,
}: {
  importId: string;
  token: string;
  onSessionInvalid: SessionInvalid;
}) {
  const validId = isUuid(importId);
  const [queueState, setQueueState] = useState<'OPEN' | 'LINKED'>('OPEN');
  const openTabRef = useRef<HTMLButtonElement | null>(null);
  const linkedTabRef = useRef<HTMLButtonElement | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [reloadTick, setReloadTick] = useState(0);
  const [view, setView] = useState<ViewState>(() =>
    validId
      ? { kind: 'loading' }
      : {
          kind: 'error',
          message: 'Không tìm thấy bản nhập, dòng bảng kê hoặc liên kết trong phạm vi được cấp.',
          correlationId: null,
        }
  );
  const [selectedLineId, setSelectedLineId] = useState<string | null>(null);
  const [shipmentIdInput, setShipmentIdInput] = useState('');
  const [reasonInput, setReasonInput] = useState('');
  const [formError, setFormError] = useState<string | null>(null);
  const [busyAction, setBusyAction] = useState(false);
  const [feedback, setFeedback] = useState<ActionFeedback>({ kind: 'none' });

  const abortRef = useRef<AbortController | null>(null);

  const reloadQueue = useCallback((nextState?: 'OPEN' | 'LINKED', nextCursor?: string | null) => {
    setView({ kind: 'loading' });
    if (nextState !== undefined) setQueueState(nextState);
    if (nextCursor !== undefined) setCursor(nextCursor);
    setSelectedLineId(null);
    setFormError(null);
    setReloadTick((n) => n + 1);
  }, []);

  useEffect(() => {
    if (!validId) return;
    abortRef.current?.abort();
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    const session = beginLedgerSession(token);
    const tick = reloadTick;

    fetchManualMatchQueue(importId, { state: queueState, limit: 50, cursor }, ctrl.signal, token)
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
        if (err instanceof ManualMatchError) {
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
          message: 'Hệ thống khớp thủ công tạm thời không phản hồi. Vui lòng thử lại sau.',
          correlationId: null,
        });
      });

    return () => {
      ctrl.abort();
    };
  }, [cursor, importId, onSessionInvalid, queueState, reloadTick, token, validId]);

  const handleLinkSubmit = useCallback(
    async (e: React.FormEvent, lineId: string) => {
      e.preventDefault();
      setFormError(null);
      setFeedback({ kind: 'none' });

      const built = buildLinkInput(shipmentIdInput, reasonInput);
      if ('error' in built) {
        setFormError(built.error);
        return;
      }

      const session = beginLedgerSession(token);
      setBusyAction(true);
      try {
        const res = await linkStatementLine(lineId, built.input, undefined, token);
        if (!isCurrentSession(session)) return;
        setFeedback({
          kind: 'success',
          message: res.replayed
            ? 'Dòng bảng kê đã được liên kết sẵn với vận đơn này (trả về bản ghi đã lưu).'
            : 'Đã liên kết thủ công dòng bảng kê với vận đơn và ghi nhận nhật ký kiểm toán.',
          correlationId: res.correlationId,
        });
        setShipmentIdInput('');
        setReasonInput('');
        reloadQueue(queueState, null);
      } catch (err) {
        if (!isCurrentSession(session)) return;
        if (err instanceof ManualMatchError) {
          if (err.kind === 'session' || err.kind === 'stale-session') {
            onSessionInvalid(session, err.correlationId);
            return;
          }
          setFeedback({
            kind: 'error',
            message: err.message,
            correlationId: err.correlationId,
          });
          return;
        }
        setFeedback({
          kind: 'error',
          message: 'Không thể liên kết dòng bảng kê.',
          correlationId: null,
        });
      } finally {
        setBusyAction(false);
      }
    },
    [onSessionInvalid, queueState, reasonInput, reloadQueue, shipmentIdInput, token]
  );

  const handleUnlinkSubmit = useCallback(
    async (e: React.FormEvent, matchId: string) => {
      e.preventDefault();
      setFormError(null);
      setFeedback({ kind: 'none' });

      const built = buildUnlinkInput(reasonInput);
      if ('error' in built) {
        setFormError(built.error);
        return;
      }

      const session = beginLedgerSession(token);
      setBusyAction(true);
      try {
        const res = await unlinkStatementLineMatch(matchId, built.input, undefined, token);
        if (!isCurrentSession(session)) return;
        setFeedback({
          kind: 'success',
          message: 'Đã hủy liên kết thủ công và lưu lại lịch sử ai/khi nào/lý do hủy.',
          correlationId: res.correlationId,
        });
        setReasonInput('');
        reloadQueue(queueState, null);
      } catch (err) {
        if (!isCurrentSession(session)) return;
        if (err instanceof ManualMatchError) {
          if (err.kind === 'session' || err.kind === 'stale-session') {
            onSessionInvalid(session, err.correlationId);
            return;
          }
          setFeedback({
            kind: 'error',
            message: err.message,
            correlationId: err.correlationId,
          });
          return;
        }
        setFeedback({
          kind: 'error',
          message: 'Không thể hủy liên kết thủ công.',
          correlationId: null,
        });
      } finally {
        setBusyAction(false);
      }
    },
    [onSessionInvalid, queueState, reasonInput, reloadQueue, token]
  );

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Link
          href="/reconciliation/carrier-statements"
          className="text-sm font-medium text-sky-700 underline hover:text-sky-900"
        >
          ← Quay lại bảng kê hãng vận chuyển
        </Link>

        <div
          className="inline-flex w-fit max-w-full items-center gap-1 overflow-x-auto rounded-lg border border-border bg-(--bg-subtle) p-1"
          role="tablist"
          aria-label="Chế độ hàng đợi"
        >
          <button
            ref={openTabRef}
            type="button"
            role="tab"
            aria-selected={queueState === 'OPEN'}
            tabIndex={queueState === 'OPEN' ? 0 : -1}
            onClick={() => reloadQueue('OPEN', null)}
            onKeyDown={(event) => {
              if (event.key === 'ArrowRight' || event.key === 'ArrowLeft' || event.key === 'End') {
                event.preventDefault();
                linkedTabRef.current?.focus();
                reloadQueue('LINKED', null);
              } else if (event.key === 'Home') {
                event.preventDefault();
                openTabRef.current?.focus();
              }
            }}
            data-state={queueState === 'OPEN' ? 'active' : 'inactive'}
            className={SEGMENT_TAB}
          >
            Chờ khớp
          </button>
          <button
            ref={linkedTabRef}
            type="button"
            role="tab"
            aria-selected={queueState === 'LINKED'}
            tabIndex={queueState === 'LINKED' ? 0 : -1}
            onClick={() => reloadQueue('LINKED', null)}
            onKeyDown={(event) => {
              if (event.key === 'ArrowLeft' || event.key === 'ArrowRight' || event.key === 'Home') {
                event.preventDefault();
                openTabRef.current?.focus();
                reloadQueue('OPEN', null);
              } else if (event.key === 'End') {
                event.preventDefault();
                linkedTabRef.current?.focus();
              }
            }}
            data-state={queueState === 'LINKED' ? 'active' : 'inactive'}
            className={SEGMENT_TAB}
          >
            Đã khớp thủ công
          </button>
        </div>
      </div>

      {feedback.kind === 'success' ? (
        <div
          role="status"
          className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-900"
        >
          <p className="font-medium">{feedback.message}</p>
          <div className="mt-1">
            <CorrelationId value={feedback.correlationId} />
          </div>
        </div>
      ) : null}

      {feedback.kind === 'error' ? (
        <div
          role="alert"
          className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-900"
        >
          <p className="font-medium">{feedback.message}</p>
          {feedback.correlationId ? (
            <div className="mt-1">
              <CorrelationId value={feedback.correlationId} />
            </div>
          ) : null}
        </div>
      ) : null}

      {view.kind === 'loading' ? <LoadingPanel label="Đang tải hàng đợi khớp thủ công..." /> : null}

      {view.kind === 'forbidden' ? (
        <ForbiddenPanel
          message="Vai trò của bạn chưa được cấp quyền truy cập và thao tác hàng đợi khớp thủ công."
          correlationId={view.correlationId}
          links={FORBIDDEN_LINKS}
        />
      ) : null}

      {view.kind === 'error' ? (
        <ErrorPanel
          title="Không thể tải hàng đợi khớp thủ công"
          error={{ message: view.message, correlationId: view.correlationId }}
          onRetry={() => reloadQueue(queueState, cursor)}
        />
      ) : null}

      {view.kind === 'ready' ? (
        <section className="space-y-4 rounded-xl border border-slate-200 bg-white p-5 shadow-xs">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-3">
            <div>
              <h2 className="text-base font-semibold text-slate-900">
                {view.page.state === 'OPEN'
                  ? 'Các dòng cần khớp thủ công'
                  : 'Các dòng đã liên kết thủ công'}
              </h2>
              <p className="mt-0.5 text-xs text-slate-600">
                Hiển thị {view.page.items.length} dòng trong bản nhập
              </p>
            </div>
            <CorrelationId value={view.correlationId} />
          </div>

          {view.page.items.length === 0 ? (
            <p className="text-sm text-slate-600">
              {view.page.state === 'OPEN'
                ? 'Không còn dòng nào cần khớp thủ công trong bản nhập này.'
                : 'Chưa có dòng nào đang được liên kết thủ công.'}
            </p>
          ) : (
            <div className="space-y-3">
              {view.page.items.map((item) => {
                const isSelected = selectedLineId === item.line_id;
                return (
                  <article key={item.line_id} className="rounded-lg border border-slate-200 p-4">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="space-y-1 text-sm">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-mono text-xs font-semibold text-slate-900">
                            Dòng #{item.row_number}
                          </span>
                          <span className="rounded-full border border-slate-200 bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-800">
                            {item.status === 'VALID' ? 'Hợp lệ' : 'Có cảnh báo'}
                          </span>
                          <span className="font-semibold text-slate-900">
                            {item.waybill ?? 'Không có mã vận đơn'}
                          </span>
                        </div>
                        <p className="text-xs text-slate-600">
                          Mã đơn nguồn: {item.source_order_id ?? '—'} · Lô: {item.batch_ref ?? '—'}{' '}
                          · Ngày báo cáo: {item.reported_on ?? '—'}
                        </p>
                        {item.auto_match ? (
                          <p className="text-xs text-slate-600">
                            Khớp tự động:{' '}
                            <span>{AUTO_MATCH_STATUS_LABEL[item.auto_match.status]}</span>
                            {item.auto_match.reason
                              ? ` (${AUTO_MATCH_REASON_LABEL[item.auto_match.reason]})`
                              : ''}
                          </p>
                        ) : (
                          <p className="text-xs text-slate-500">Chưa chạy khớp tự động</p>
                        )}
                        {item.active_match ? (
                          <div className="mt-1 rounded-md bg-slate-50 px-3 py-2 text-xs text-slate-700">
                            <p>
                              Vận đơn liên kết:{' '}
                              {item.active_match.shipment_in_scope &&
                              item.active_match.shipment_id ? (
                                <span className="block font-mono text-xs text-(--text-secondary)">
                                  {item.active_match.shipment_id}
                                </span>
                              ) : (
                                <span className="italic text-amber-800">
                                  Vận đơn ngoài phạm vi truy cập
                                </span>
                              )}
                            </p>
                            <p className="mt-0.5">
                              Lý do liên kết: {item.active_match.link_reason}
                            </p>
                          </div>
                        ) : null}
                      </div>

                      <div>
                        {queueState === 'OPEN' ? (
                          <button
                            type="button"
                            onClick={() => {
                              setSelectedLineId(isSelected ? null : item.line_id);
                              setFormError(null);
                              setShipmentIdInput('');
                              setReasonInput('');
                            }}
                            className="rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800"
                          >
                            {isSelected ? 'Đóng biểu mẫu' : 'Liên kết vận đơn'}
                          </button>
                        ) : item.active_match ? (
                          <button
                            type="button"
                            onClick={() => {
                              setSelectedLineId(isSelected ? null : item.line_id);
                              setFormError(null);
                              setReasonInput('');
                            }}
                            className="rounded-lg border border-rose-300 bg-rose-50 px-3 py-1.5 text-xs font-medium text-rose-800 hover:bg-rose-100"
                          >
                            {isSelected ? 'Đóng biểu mẫu' : 'Hủy liên kết'}
                          </button>
                        ) : null}
                      </div>
                    </div>

                    {isSelected && queueState === 'OPEN' ? (
                      <form
                        onSubmit={(e) => {
                          void handleLinkSubmit(e, item.line_id);
                        }}
                        className="mt-4 space-y-3 border-t border-slate-200 pt-3"
                        noValidate
                      >
                        <div>
                          <label
                            htmlFor={`link-shipment-${item.line_id}`}
                            className="block text-xs font-medium text-slate-700"
                          >
                            Mã vận đơn cần liên kết
                          </label>
                          <input
                            id={`link-shipment-${item.line_id}`}
                            type="text"
                            value={shipmentIdInput}
                            onChange={(e) => setShipmentIdInput(e.target.value)}
                            placeholder="11111111-1111-4111-8111-111111111111"
                            className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-1.5 text-sm text-slate-900"
                          />
                        </div>
                        <div>
                          <label
                            htmlFor={`link-reason-${item.line_id}`}
                            className="block text-xs font-medium text-slate-700"
                          >
                            Lý do khớp thủ công (3–500 ký tự)
                          </label>
                          <input
                            id={`link-reason-${item.line_id}`}
                            type="text"
                            value={reasonInput}
                            onChange={(e) => setReasonInput(e.target.value)}
                            placeholder="Ví dụ: HVC cấp lại mã vận đơn phụ cùng đơn hàng DH-1002"
                            className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-1.5 text-sm text-slate-900"
                          />
                        </div>
                        {formError ? (
                          <p role="alert" className="text-xs font-medium text-rose-700">
                            {formError}
                          </p>
                        ) : null}
                        <button
                          type="submit"
                          disabled={busyAction}
                          className="rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50"
                        >
                          Xác nhận liên kết
                        </button>
                      </form>
                    ) : null}

                    {isSelected && queueState === 'LINKED' && item.active_match ? (
                      <form
                        onSubmit={(e) => {
                          if (item.active_match) {
                            void handleUnlinkSubmit(e, item.active_match.id);
                          }
                        }}
                        className="mt-4 space-y-3 border-t border-slate-200 pt-3"
                        noValidate
                      >
                        <div>
                          <label
                            htmlFor={`unlink-reason-${item.line_id}`}
                            className="block text-xs font-medium text-slate-700"
                          >
                            Lý do hủy liên kết (3–500 ký tự)
                          </label>
                          <input
                            id={`unlink-reason-${item.line_id}`}
                            type="text"
                            value={reasonInput}
                            onChange={(e) => setReasonInput(e.target.value)}
                            placeholder="Ví dụ: Gán nhầm vận đơn, cần nối lại mã đúng"
                            className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-1.5 text-sm text-slate-900"
                          />
                        </div>
                        {formError ? (
                          <p role="alert" className="text-xs font-medium text-rose-700">
                            {formError}
                          </p>
                        ) : null}
                        <button
                          type="submit"
                          disabled={busyAction}
                          className="rounded-lg bg-rose-700 px-3 py-1.5 text-xs font-medium text-white hover:bg-rose-800 disabled:opacity-50"
                        >
                          Xác nhận hủy liên kết
                        </button>
                      </form>
                    ) : null}
                  </article>
                );
              })}
            </div>
          )}

          {view.page.next_cursor ? (
            <div className="pt-2">
              <button
                type="button"
                onClick={() => reloadQueue(queueState, view.page.next_cursor)}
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

export function ManualMatchQueuePanel({ importId }: { importId: string }) {
  return (
    <SessionScreen
      title="Hàng đợi khớp vận đơn thủ công"
      intro="Xem các dòng bảng kê chưa khớp tự động, gán hoặc hủy liên kết thủ công có lý do và lưu vết kiểm toán."
    >
      {(token, onSessionInvalid) => (
        <ManualMatchQueueContent
          importId={importId}
          token={token}
          onSessionInvalid={onSessionInvalid}
        />
      )}
    </SessionScreen>
  );
}

'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import {
  AlertTriangle,
  ArrowRightLeft,
  CheckCircle2,
  Lock,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react';
import {
  CorrelationId,
  ErrorPanel,
  ForbiddenPanel,
  LoadingPanel,
} from '@/components/notifications/StatePanels';
import { clientRequestId, isUuid } from '@/features/cod-ledger/cod-ledger-api';
import type { SessionInvalid } from '@/features/cod-ledger/SessionScreen';
import { beginLedgerSession, isCurrentSession } from '@/features/cod-ledger/session-end';
import { useSessionRequest } from '@/features/cod-ledger/useSessionRequest';
import {
  CUSTODY_PAGE_SIZES,
  EVENT_TYPE_LABELS,
  loadReturnCustody,
  recordReturnHandover,
  ReturnHandoverError,
  type CustodyPageSize,
  type HandoverFailureKind,
  type ReturnCustodyPage,
} from './return-custody-api';

const dateTimeFmt = new Intl.DateTimeFormat('vi-VN', {
  dateStyle: 'short',
  timeStyle: 'medium',
});

function formatTime(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : dateTimeFmt.format(date);
}

function shortId(id: string | null): string {
  if (!id) return '—';
  return id.slice(0, 8);
}

interface HandoverFeedback {
  tone: 'success' | 'warn' | 'error';
  message: string;
  correlationId: string | null;
}

function CustodyContent({
  token,
  returnId,
  data,
  onPrev,
  onNext,
  onRefreshFresh,
  onSessionInvalid,
}: {
  token: string;
  returnId: string;
  data: ReturnCustodyPage;
  onPrev: () => void;
  onNext: () => void;
  onRefreshFresh: () => void;
  onSessionInvalid: SessionInvalid;
}) {
  const { custody } = data;
  const [toUserId, setToUserId] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [feedback, setFeedback] = useState<HandoverFeedback | null>(null);
  const keyRef = useRef<string>(clientRequestId());
  const submittingRef = useRef(false);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  const trimmedRecipient = toUserId.trim();
  const recipientValid = isUuid(trimmedRecipient);
  const hasPrev = data.page > 1;
  const hasNext = data.custody.events.length === data.pageSize;

  async function handleHandover(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submittingRef.current || !recipientValid) return;

    submittingRef.current = true;
    setSubmitting(true);
    setFeedback(null);

    const session = beginLedgerSession(token);
    const controller = new AbortController();
    abortRef.current = controller;

    try {
      const result = await recordReturnHandover(
        token,
        returnId,
        trimmedRecipient,
        keyRef.current,
        controller.signal
      );
      if (controller.signal.aborted || !isCurrentSession(session)) return;
      keyRef.current = clientRequestId();
      setToUserId('');
      setFeedback({
        tone: 'success',
        message: result.replayed
          ? `Đã đồng bộ lại lượt bàn giao #${result.event.seq} (chống ghi trùng).`
          : `Đã ghi nhận bàn giao #${result.event.seq} cho ${shortId(result.event.to_user_id)}.`,
        correlationId: result.correlationId,
      });
      onRefreshFresh();
    } catch (caught: unknown) {
      if (!isCurrentSession(session)) return;
      if (
        caught instanceof ReturnHandoverError &&
        (caught.kind === 'session' || caught.kind === 'stale-session')
      ) {
        onSessionInvalid(session, caught.correlationId);
        return;
      }
      if (controller.signal.aborted) return;
      const err =
        caught instanceof ReturnHandoverError
          ? caught
          : new ReturnHandoverError('unavailable', null);
      const warnKinds: HandoverFailureKind[] = [
        'forbidden',
        'same-holder',
        'conflict',
        'not-found',
      ];
      setFeedback({
        tone: warnKinds.includes(err.kind) ? 'warn' : 'error',
        message: err.message,
        correlationId: err.correlationId,
      });
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
      submittingRef.current = false;
      setSubmitting(false);
    }
  }

  return (
    <div className="space-y-6">
      <section aria-labelledby="custody-summary-heading" className="modern-card p-4 sm:p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 id="custody-summary-heading" className="font-semibold">
              Trạng thái niêm phong chuỗi lưu giữ
            </h2>
            <p className="mt-0.5 text-sm text-(--text-secondary)">
              Mọi lượt bàn giao và lượt mở xem đều được nối vào chuỗi sự kiện bất biến.
            </p>
          </div>
          <span
            data-testid="custody-seal-badge"
            className={
              custody.page_chain_intact
                ? 'inline-flex items-center gap-1.5 rounded-full border border-(--status-ok-border) bg-(--status-ok-bg) px-3 py-1 text-xs font-semibold text-(--status-ok-text)'
                : 'inline-flex items-center gap-1.5 rounded-full border border-(--status-risk-border) bg-(--status-risk-bg) px-3 py-1 text-xs font-semibold text-(--status-risk-text)'
            }
          >
            {custody.page_chain_intact ? (
              <>
                <ShieldCheck aria-hidden="true" className="h-3.5 w-3.5" />
                Chuỗi niêm phong nguyên vẹn
              </>
            ) : (
              <>
                <ShieldAlert aria-hidden="true" className="h-3.5 w-3.5" />
                Phát hiện sai lệch niêm phong
              </>
            )}
          </span>
        </div>

        <dl className="mt-4 grid gap-3 border-t border-(--border-subtle) pt-4 sm:grid-cols-3">
          <div className="min-w-0">
            <dt className="text-xs text-(--text-secondary)">Người giữ kiện hiện tại</dt>
            <dd
              data-testid="custody-current-holder"
              className="mt-1 font-mono text-sm font-semibold break-all"
            >
              {custody.current_holder_user_id ?? 'Chưa có lượt bàn giao'}
            </dd>
          </div>
          <div className="min-w-0">
            <dt className="text-xs text-(--text-secondary)">Mốc phân trang cố định</dt>
            <dd
              data-testid="custody-anchor-seq"
              className="mt-1 text-sm font-semibold tabular-nums"
            >
              Sự kiện #{data.asOfSeq}
            </dd>
          </div>
          <div className="min-w-0">
            <dt className="text-xs text-(--text-secondary)">Mã hồ sơ hoàn</dt>
            <dd className="mt-1 font-mono text-sm font-semibold break-all">{custody.return_id}</dd>
          </div>
        </dl>
      </section>

      {!custody.page_chain_intact && (
        <section
          role="alert"
          data-testid="custody-tamper-alert"
          className="flex items-start gap-3 rounded-xl border border-(--status-risk-border) bg-(--status-risk-bg) p-4 text-sm"
        >
          <ShieldAlert
            aria-hidden="true"
            className="mt-0.5 h-5 w-5 shrink-0 text-(--status-risk-text)"
          />
          <div className="space-y-1">
            <p className="font-semibold">
              Cảnh báo: một hoặc nhiều bản ghi trên trang này không khớp mã băm niêm phong
            </p>
            <p className="text-(--text-secondary)">
              Hãy lưu lại mã tra cứu bên dưới và báo quản trị viên kiểm tra nhật ký dữ liệu.
            </p>
            <CorrelationId value={data.correlationId} />
          </div>
        </section>
      )}

      {feedback && (
        <section
          role={feedback.tone === 'success' ? 'status' : 'alert'}
          data-testid={`handover-feedback-${feedback.tone}`}
          className={
            feedback.tone === 'success'
              ? 'flex items-start gap-3 rounded-xl border border-(--status-ok-border) bg-(--status-ok-bg) p-4 text-sm'
              : feedback.tone === 'warn'
                ? 'flex items-start gap-3 rounded-xl border border-(--status-warn-border) bg-(--status-warn-bg) p-4 text-sm'
                : 'flex items-start gap-3 rounded-xl border border-(--status-risk-border) bg-(--status-risk-bg) p-4 text-sm'
          }
        >
          {feedback.tone === 'success' ? (
            <CheckCircle2
              aria-hidden="true"
              className="mt-0.5 h-5 w-5 shrink-0 text-(--status-ok-text)"
            />
          ) : feedback.tone === 'warn' ? (
            <Lock
              aria-hidden="true"
              className="mt-0.5 h-5 w-5 shrink-0 text-(--status-warn-text)"
            />
          ) : (
            <AlertTriangle
              aria-hidden="true"
              className="mt-0.5 h-5 w-5 shrink-0 text-(--status-risk-text)"
            />
          )}
          <div className="space-y-1">
            <p className="font-semibold">{feedback.message}</p>
            <CorrelationId value={feedback.correlationId} />
          </div>
        </section>
      )}

      <form
        onSubmit={handleHandover}
        aria-labelledby="handover-form-heading"
        className="modern-card space-y-4 p-4 sm:p-5"
      >
        <div>
          <h2 id="handover-form-heading" className="font-semibold">
            Ghi nhận bàn giao kiện hoàn
          </h2>
          <p className="mt-0.5 text-sm text-(--text-secondary)">
            Người nhận phải là nhân sự đang hoạt động có quyền nhận hàng hoàn tại đúng kho của kiện.
          </p>
        </div>

        <div className="flex flex-wrap items-end gap-3">
          <div className="min-w-0 flex-1 space-y-1.5">
            <label htmlFor="handover-recipient-id" className="block text-sm font-semibold">
              Mã nhân sự nhận bàn giao (UUID)
            </label>
            <input
              id="handover-recipient-id"
              type="text"
              value={toUserId}
              disabled={submitting}
              placeholder="xxxxxxxx-xxxx-4xxx-8xxx-xxxxxxxxxxxx"
              onChange={(event) => {
                setToUserId(event.target.value);
                keyRef.current = clientRequestId();
              }}
              className="w-full rounded-lg border border-(--border-subtle) px-3 py-2 font-mono text-sm focus:border-(--border-focus) focus:outline-none"
            />
          </div>
          <button
            type="submit"
            className="btn-primary shrink-0"
            disabled={submitting || !recipientValid}
            aria-busy={submitting}
          >
            <ArrowRightLeft aria-hidden="true" className="mr-1.5 inline h-4 w-4" />
            {submitting ? 'Đang ghi nhận…' : 'Ghi nhận bàn giao'}
          </button>
        </div>
      </form>

      <section
        aria-labelledby="custody-events-heading"
        className="modern-card space-y-4 p-4 sm:p-5"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 id="custody-events-heading" className="font-semibold">
            Lịch sử chuỗi lưu giữ (Trang {data.page})
          </h2>
          <span className="text-xs text-(--text-secondary) tabular-nums">
            Hiển thị {custody.events.length} sự kiện tính đến mốc #{data.asOfSeq}
          </span>
        </div>

        <div
          role="region"
          aria-label="Bảng lịch sử chuỗi lưu giữ"
          tabIndex={0}
          className="overflow-x-auto focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--border-focus)"
        >
          <table aria-labelledby="custody-events-heading" className="w-full min-w-max text-sm">
            <thead className="text-(--text-secondary)">
              <tr>
                <th scope="col" className="pb-2 pr-3 text-left">
                  STT
                </th>
                <th scope="col" className="pb-2 px-2 text-left">
                  Sự kiện
                </th>
                <th scope="col" className="pb-2 px-2 text-left">
                  Người thực hiện
                </th>
                <th scope="col" className="pb-2 px-2 text-left">
                  Bàn giao (Từ → Đến)
                </th>
                <th scope="col" className="pb-2 px-2 text-left">
                  Thời điểm
                </th>
                <th scope="col" className="pb-2 pl-2 text-right">
                  Mã niêm phong
                </th>
              </tr>
            </thead>
            <tbody>
              {custody.events.map((ev) => (
                <tr key={ev.seq} className="border-t border-(--border-subtle)">
                  <th scope="row" className="py-2.5 pr-3 text-left font-semibold tabular-nums">
                    #{ev.seq}
                  </th>
                  <td className="py-2.5 px-2">
                    <span
                      className={
                        ev.event_type === 'HANDOVER'
                          ? 'inline-flex items-center rounded-full border border-(--status-ok-border) bg-(--status-ok-bg) px-2.5 py-0.5 text-xs font-semibold text-(--status-ok-text)'
                          : 'inline-flex items-center rounded-full border border-(--status-info-border) bg-(--status-info-bg) px-2.5 py-0.5 text-xs font-semibold text-(--status-info-text)'
                      }
                    >
                      {EVENT_TYPE_LABELS[ev.event_type]}
                    </span>
                  </td>
                  <td className="py-2.5 px-2 font-mono text-xs">{shortId(ev.actor_user_id)}</td>
                  <td className="py-2.5 px-2 font-mono text-xs text-(--text-secondary)">
                    {ev.event_type === 'HANDOVER'
                      ? `${shortId(ev.from_user_id)} → ${shortId(ev.to_user_id)}`
                      : '—'}
                  </td>
                  <td className="py-2.5 px-2 tabular-nums text-(--text-secondary)">
                    {formatTime(ev.occurred_at)}
                  </td>
                  <td className="py-2.5 pl-2 text-right font-mono text-xs text-(--text-secondary)">
                    {ev.event_hash.slice(0, 12)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-(--border-subtle) pt-3">
          <span className="text-xs text-(--text-secondary)">
            Các trang tiếp theo giữ cố định mốc #{data.asOfSeq} để lượt mở xem mới không làm lệch
            thứ tự.
          </span>
          <div className="flex items-center gap-2">
            <button type="button" className="btn-secondary" disabled={!hasPrev} onClick={onPrev}>
              Trang trước
            </button>
            <button type="button" className="btn-secondary" disabled={!hasNext} onClick={onNext}>
              Trang sau
            </button>
          </div>
        </div>
      </section>
    </div>
  );
}

export function ReturnCustodyPanel({
  returnId,
  token,
  onSessionInvalid,
}: {
  returnId: string;
  token: string;
  onSessionInvalid: SessionInvalid;
}) {
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<CustodyPageSize>(20);
  const [asOfSeq, setAsOfSeq] = useState<number | null>(null);
  const [attempt, setAttempt] = useState(0);

  const query = useMemo(
    () => ({ returnId, page, pageSize, asOfSeq, attempt }),
    [returnId, page, pageSize, asOfSeq, attempt]
  );

  const { loading, data, failure } = useSessionRequest(
    token,
    query,
    loadReturnCustody,
    onSessionInvalid
  );

  function refreshFresh() {
    setPage(1);
    setAsOfSeq(null);
    setAttempt((current) => current + 1);
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3 text-sm">
          <Link href="/returns/expected" className="text-(--text-secondary) underline">
            Hàng hoàn chờ nhập kho
          </Link>
          <label htmlFor="custody-page-size" className="text-(--text-secondary)">
            Mỗi trang
          </label>
          <select
            id="custody-page-size"
            value={pageSize}
            disabled={loading}
            onChange={(event) => {
              setPageSize(Number(event.target.value) as CustodyPageSize);
              setPage(1);
              setAsOfSeq(null);
            }}
            className="rounded-lg border border-(--border-subtle) px-2.5 py-1.5 text-sm tabular-nums"
          >
            {CUSTODY_PAGE_SIZES.map((size) => (
              <option key={size} value={size}>
                {size} sự kiện
              </option>
            ))}
          </select>
        </div>

        <button type="button" className="btn-secondary" disabled={loading} onClick={refreshFresh}>
          <RefreshCw aria-hidden="true" className="mr-1.5 inline h-4 w-4" />
          Làm mới chuỗi
        </button>
      </div>

      {loading && <LoadingPanel label="Đang tải chuỗi lưu giữ hàng hoàn…" />}
      {!loading && data?.status === 'not-found' && (
        <section role="alert" data-testid="state-not-found" className="modern-card space-y-3 p-6">
          <h2 className="flex items-center gap-2 font-semibold">
            <AlertTriangle aria-hidden="true" className="h-5 w-5 text-(--status-warn-text)" />
            Không tìm thấy hồ sơ hàng hoàn (404)
          </h2>
          <p className="text-sm text-(--text-secondary)">
            Hồ sơ hoàn hàng không tồn tại hoặc nằm ngoài phạm vi kho/chi nhánh bạn được cấp quyền.
          </p>
          <CorrelationId value={data.correlationId} />
          <Link href="/returns/expected" className="btn-secondary">
            Về danh sách hàng hoàn
          </Link>
        </section>
      )}
      {!loading && data?.status === 'ok' && (
        <CustodyContent
          token={token}
          returnId={returnId}
          data={data.data}
          onPrev={() => setPage((current) => Math.max(1, current - 1))}
          onNext={() => {
            setAsOfSeq(data.data.asOfSeq);
            setPage((current) => current + 1);
          }}
          onRefreshFresh={refreshFresh}
          onSessionInvalid={onSessionInvalid}
        />
      )}
      {!loading && !data && failure && failure.error.kind === 'forbidden' && (
        <ForbiddenPanel
          message="Vai trò của bạn chưa được cấp quyền xem chuỗi lưu giữ hàng hoàn."
          correlationId={failure.correlationId}
          links={[{ href: '/', label: 'Về bảng điều khiển' }]}
        />
      )}
      {!loading && !data && failure && failure.error.kind !== 'forbidden' && (
        <ErrorPanel
          title="Chưa tải được chuỗi lưu giữ hàng hoàn"
          error={{
            message: 'Hãy thử tải lại lịch sử chuỗi lưu giữ.',
            correlationId: failure.correlationId,
          }}
          onRetry={refreshFresh}
        />
      )}
    </div>
  );
}

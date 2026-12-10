'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRightLeft,
  CheckCircle2,
  Lock,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react';
import { CorrelationId, LoadingPanel } from '@/components/notifications/StatePanels';
import { EmptyState } from '@/components/ui/EmptyState';
import { FilterBar } from '@/components/ui/FilterBar';
import { SectionCard } from '@/components/ui/SectionCard';
import { StatCard } from '@/components/ui/StatCard';
import { StatusBadge } from '@/components/ui/StatusBadge';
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

const HISTORY_COLUMNS = [
  'STT',
  'Sự kiện',
  'Người thực hiện',
  'Bàn giao (Từ → Đến)',
  'Thời điểm',
  'Tham chiếu',
];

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
  const people = [
    ...new Set(
      [
        custody.current_holder_user_id,
        ...custody.events.flatMap((event) => [
          event.actor_user_id,
          event.from_user_id,
          event.to_user_id,
        ]),
      ].filter((id): id is string => Boolean(id))
    ),
  ];
  const person = (id: string | null) => (id ? `Nhân sự ${people.indexOf(id) + 1}` : '—');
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
          : `Đã ghi nhận bàn giao #${result.event.seq}.`,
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
    <div className="console-stack">
      <SectionCard
        title="Trạng thái niêm phong chuỗi lưu giữ"
        description="Mọi lượt bàn giao và lượt mở xem đều được nối vào chuỗi sự kiện bất biến."
      >
        <div className="space-y-4">
          <StatusBadge
            testId="custody-seal-badge"
            tone={custody.page_chain_intact ? 'ok' : 'risk'}
            icon={custody.page_chain_intact ? ShieldCheck : ShieldAlert}
            label={
              custody.page_chain_intact
                ? 'Chuỗi niêm phong nguyên vẹn'
                : 'Phát hiện sai lệch niêm phong'
            }
          />
          <div className="grid grid-cols-2 gap-3">
            <StatCard
              label="Sự kiện trên trang"
              value={custody.events.length}
              tone={custody.events.length > 0 ? 'info' : 'neutral'}
            />
            <StatCard
              label="Mốc phân trang cố định"
              value={`Sự kiện #${data.asOfSeq}`}
              valueTestId="custody-anchor-seq"
              tone={data.asOfSeq > 0 ? 'brand' : 'neutral'}
            />
          </div>
          <dl>
            <dt className="text-sm text-(--text-secondary)">Người giữ kiện hiện tại</dt>
            <dd data-testid="custody-current-holder" className="mt-1 text-sm">
              {custody.current_holder_user_id ? (
                <>
                  <span className="font-medium">{person(custody.current_holder_user_id)}</span>
                  <details className="mt-1 text-(--text-secondary)">
                    <summary className="cursor-pointer">Chi tiết kỹ thuật</summary>
                    <p>
                      Mã nhân sự:{' '}
                      <code className="break-all font-mono">{custody.current_holder_user_id}</code>
                    </p>
                  </details>
                </>
              ) : (
                'Chưa có lượt bàn giao'
              )}
            </dd>
          </dl>
          <details className="text-xs text-(--text-secondary)">
            <summary className="cursor-pointer">Chi tiết kỹ thuật của hồ sơ hoàn</summary>
            <p>
              Mã hồ sơ hoàn: <code className="break-all font-mono">{custody.return_id}</code>
            </p>
          </details>
        </div>
      </SectionCard>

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
            <CorrelationId value={data.correlationId} disclosure />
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
            <CorrelationId value={feedback.correlationId} disclosure />
          </div>
        </section>
      )}

      <SectionCard
        title="Ghi nhận bàn giao kiện hoàn"
        description="Người nhận phải là nhân sự đang hoạt động có quyền nhận hàng hoàn tại đúng kho của kiện."
      >
        <form onSubmit={handleHandover} aria-label="Ghi nhận bàn giao kiện hoàn">
          <div className="flex flex-wrap items-end gap-3">
            <div className="min-w-0 flex-1 space-y-1.5">
              <label htmlFor="handover-recipient-id" className="block text-sm font-semibold">
                Mã nhân sự nhận bàn giao
              </label>
              <input
                id="handover-recipient-id"
                type="text"
                value={toUserId}
                disabled={submitting}
                placeholder="Nhập mã nhân sự"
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
      </SectionCard>

      <SectionCard title={`Lịch sử chuỗi lưu giữ (Trang ${data.page})`}>
        <div className="space-y-4">
          <p className="text-xs tabular-nums text-(--text-secondary)">
            Hiển thị {custody.events.length} sự kiện tính đến mốc #{data.asOfSeq}
          </p>
          {custody.events.length === 0 ? (
            <EmptyState
              kind="first-use"
              variant="plain"
              title="Chưa có sự kiện trong chuỗi lưu giữ"
            />
          ) : (
            <div
              role="region"
              aria-label="Bảng lịch sử chuỗi lưu giữ"
              tabIndex={0}
              className="overflow-x-auto focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--border-focus)"
            >
              <table
                role="table"
                aria-label="Lịch sử chuỗi lưu giữ"
                className="block w-full table-fixed text-sm md:table"
              >
                <thead
                  role="rowgroup"
                  className="sr-only bg-(--bg-subtle) text-(--text-secondary) md:not-sr-only md:table-header-group"
                >
                  <tr role="row">
                    {HISTORY_COLUMNS.map((label) => (
                      <th key={label} scope="col" className="p-2 text-left">
                        <span className="clamp-2" title={label}>
                          {label}
                        </span>
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody role="rowgroup" className="grid gap-3 md:table-row-group">
                  {custody.events.map((ev) => {
                    const handover = ev.event_type === 'HANDOVER';
                    const values = [
                      EVENT_TYPE_LABELS[ev.event_type],
                      person(ev.actor_user_id),
                      handover ? `${person(ev.from_user_id)} → ${person(ev.to_user_id)}` : '—',
                      formatTime(ev.occurred_at),
                    ];
                    return (
                      <tr
                        key={ev.seq}
                        role="row"
                        className="grid min-w-0 gap-2 rounded-lg border border-(--border-subtle) p-3 md:table-row md:rounded-none md:border-x-0 md:border-t-0"
                      >
                        <th scope="row" className="text-left font-semibold tabular-nums md:p-2">
                          #{ev.seq}
                        </th>
                        {values.map((value, index) => (
                          <td
                            key={HISTORY_COLUMNS[index + 1]}
                            role="cell"
                            className="flex min-w-0 justify-between gap-2 md:table-cell md:p-2"
                          >
                            <span aria-hidden="true" className="text-(--text-secondary) md:hidden">
                              {HISTORY_COLUMNS[index + 1]}
                            </span>
                            <span className="clamp-2 min-w-0 tabular-nums" title={value}>
                              {index === 0 ? (
                                <StatusBadge tone={handover ? 'ok' : 'info'} label={value} />
                              ) : (
                                value
                              )}
                            </span>
                          </td>
                        ))}
                        <td role="cell" className="min-w-0 md:p-2">
                          <details className="text-xs text-(--text-secondary)">
                            <summary className="cursor-pointer">Chi tiết kỹ thuật</summary>
                            <dl className="mt-1 break-all">
                              <dt>Mã niêm phong</dt>
                              <dd>
                                <code>{ev.event_hash}</code>
                              </dd>
                              <dt>Mã người thực hiện</dt>
                              <dd>
                                <code>{ev.actor_user_id ?? '—'}</code>
                              </dd>
                              {handover && (
                                <>
                                  <dt>Mã người bàn giao</dt>
                                  <dd>
                                    <code>{ev.from_user_id ?? '—'}</code>
                                  </dd>
                                  <dt>Mã người nhận</dt>
                                  <dd>
                                    <code>{ev.to_user_id ?? '—'}</code>
                                  </dd>
                                </>
                              )}
                            </dl>
                          </details>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}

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
        </div>
      </SectionCard>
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
      <FilterBar
        label="Hiển thị lịch sử chuỗi lưu giữ"
        idPrefix="custody"
        fields={[]}
        onChange={() => {}}
        onClear={() => {}}
        showClear={false}
      >
        <div className="flex w-full min-w-0 flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-3 text-sm">
            <Link href="/returns/expected" className="btn-secondary">
              <ArrowLeft aria-hidden="true" size={16} />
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
              className="modern-input h-10 rounded-md px-3 tabular-nums"
            >
              {CUSTODY_PAGE_SIZES.map((size) => (
                <option key={size} value={size}>
                  {size} sự kiện
                </option>
              ))}
            </select>
          </div>
          <button type="button" className="btn-secondary" disabled={loading} onClick={refreshFresh}>
            <RefreshCw aria-hidden="true" size={16} />
            Làm mới chuỗi
          </button>
        </div>
      </FilterBar>

      {loading && <LoadingPanel label="Đang tải chuỗi lưu giữ hàng hoàn…" />}
      {!loading && data?.status === 'not-found' && (
        <EmptyState
          kind="error"
          testId="state-not-found"
          title="Không tìm thấy hồ sơ hàng hoàn (404)"
          description="Hồ sơ hoàn hàng không tồn tại hoặc nằm ngoài phạm vi kho/chi nhánh bạn được cấp quyền."
          action={
            <Link href="/returns/expected" className="btn-secondary">
              Về danh sách hàng hoàn
            </Link>
          }
        >
          <CorrelationId value={data.correlationId} disclosure />
        </EmptyState>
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
        <EmptyState
          kind="forbidden"
          testId="state-forbidden"
          title="Bạn không có quyền xem nội dung này (403)"
          description="Vai trò của bạn chưa được cấp quyền xem chuỗi lưu giữ hàng hoàn."
          action={
            <Link href="/" className="btn-secondary">
              Về bảng điều khiển
            </Link>
          }
        >
          <CorrelationId value={failure.correlationId} disclosure />
        </EmptyState>
      )}
      {!loading && !data && failure && failure.error.kind !== 'forbidden' && (
        <EmptyState
          kind="error"
          testId="state-error"
          title="Chưa tải được chuỗi lưu giữ hàng hoàn"
          description="Hãy thử tải lại lịch sử chuỗi lưu giữ."
          action={
            <button type="button" className="btn-secondary" onClick={refreshFresh}>
              Thử lại
            </button>
          }
        >
          <CorrelationId value={failure.correlationId} disclosure />
        </EmptyState>
      )}
    </div>
  );
}

'use client';

import { Lock, RefreshCw } from 'lucide-react';
import { useEffect, useState } from 'react';
import { CorrelationId } from '@/components/notifications/StatePanels';
import type { SessionInvalid } from '@/features/cod-ledger/SessionScreen';
import { beginLedgerSession, isCurrentSession } from '@/features/cod-ledger/session-end';
import {
  listSupportAccessRequests,
  SupportAccessError,
  type SupportRequestEvent,
} from './support-access-api';

const METHOD_LABELS: Record<string, string> = {
  GET: 'Xem',
  HEAD: 'Xem',
  POST: 'Tạo / gửi',
  PUT: 'Cập nhật',
  PATCH: 'Cập nhật',
  DELETE: 'Xóa',
};

type LoadState =
  | { kind: 'loading' }
  | { kind: 'ready' }
  | { kind: 'forbidden'; correlationId: string | null }
  | { kind: 'error'; message: string; correlationId: string | null };

function formatDateTime(iso: string): string {
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return iso;
  return new Intl.DateTimeFormat('vi-VN', {
    dateStyle: 'short',
    timeStyle: 'medium',
    timeZone: 'Asia/Ho_Chi_Minh',
  }).format(parsed);
}

const shortId = (id: string | null) => (id ? `${id.slice(0, 8)}…` : '—');

/**
 * FEAT-SEC-02 C2 (D11): every request Ship Dễ support made under this shop's grants, newest
 * first. Only the owner (iam:shop_config) may read it; other roles see a dedicated notice and no
 * request is sent.
 */
export function SupportRequestLog({
  token,
  canManage,
  onSessionInvalid,
}: {
  token: string;
  canManage: boolean;
  onSessionInvalid: SessionInvalid;
}) {
  const [items, setItems] = useState<SupportRequestEvent[]>([]);
  const [page, setPage] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [state, setState] = useState<LoadState>({ kind: 'loading' });
  // Each change of `request` loads one page; `nonce` makes "Tải lại" refetch page 1.
  const [request, setRequest] = useState({ page: 1, nonce: 0 });
  const [busy, setBusy] = useState(true);

  useEffect(() => {
    if (!canManage) return;
    const target = request.page;
    const controller = new AbortController();
    const session = beginLedgerSession(token);
    listSupportAccessRequests(token, target, controller.signal)
      .then((res) => {
        if (controller.signal.aborted || !isCurrentSession(session)) return;
        setItems((prev) => (target === 1 ? res.page.items : [...prev, ...res.page.items]));
        setPage(res.page.page);
        setHasMore(res.page.has_more);
        setState({ kind: 'ready' });
        setBusy(false);
      })
      .catch((caught: unknown) => {
        if (!isCurrentSession(session)) return;
        if (
          caught instanceof SupportAccessError &&
          (caught.kind === 'session' || caught.kind === 'stale-session')
        ) {
          onSessionInvalid(session, caught.correlationId);
          return;
        }
        if (controller.signal.aborted) return;
        const err =
          caught instanceof SupportAccessError
            ? caught
            : new SupportAccessError('unavailable', null);
        setState(
          err.kind === 'forbidden'
            ? { kind: 'forbidden', correlationId: err.correlationId }
            : {
                kind: 'error',
                message:
                  err.kind === 'invalid'
                    ? err.message
                    : 'Không tải được nhật ký yêu cầu hỗ trợ. Vui lòng thử lại.',
                correlationId: err.correlationId,
              }
        );
        setBusy(false);
      });
    return () => controller.abort();
  }, [canManage, token, onSessionInvalid, request]);

  const reload = () => {
    setBusy(true);
    setState({ kind: 'loading' });
    setRequest((prev) => ({ page: 1, nonce: prev.nonce + 1 }));
  };
  const loadMore = () => {
    setBusy(true);
    setRequest((prev) => ({ page: page + 1, nonce: prev.nonce + 1 }));
  };

  return (
    <section
      aria-labelledby="support-request-log-heading"
      aria-busy={busy}
      data-testid="support-request-log"
      className="modern-card space-y-3 p-4 sm:p-5"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 id="support-request-log-heading" className="font-semibold">
            Nhật ký truy cập của Ship Dễ hỗ trợ
          </h2>
          <p className="mt-0.5 text-sm text-(--text-secondary)">
            Mỗi yêu cầu nhân viên hỗ trợ gửi trong thời gian cửa hàng cấp quyền đều được ghi lại:
            thời điểm, thao tác, màn hình và kết quả. Nội dung dữ liệu không được lưu.
          </p>
        </div>
        {canManage && (
          <button
            type="button"
            className="btn-secondary inline-flex items-center gap-1.5 px-2.5 py-1 text-xs"
            disabled={busy}
            onClick={reload}
          >
            <RefreshCw aria-hidden="true" className="h-3.5 w-3.5" />
            Tải lại
          </button>
        )}
      </div>

      {!canManage || state.kind === 'forbidden' ? (
        <div
          role="note"
          data-testid="support-request-log-forbidden"
          className="flex items-start gap-2 rounded-lg border border-(--status-warn-border) bg-(--status-warn-bg) p-3 text-sm"
        >
          <Lock aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" />
          <div className="space-y-1">
            <p>Chỉ Chủ cửa hàng được xem nhật ký truy cập của Ship Dễ hỗ trợ.</p>
            {state.kind === 'forbidden' && <CorrelationId value={state.correlationId} />}
          </div>
        </div>
      ) : state.kind === 'loading' ? (
        <p role="status" data-testid="support-request-log-loading" className="text-sm">
          Đang tải nhật ký yêu cầu hỗ trợ…
        </p>
      ) : state.kind === 'error' && items.length === 0 ? (
        <div
          role="alert"
          data-testid="support-request-log-error"
          className="space-y-2 rounded-lg border border-(--status-risk-border) bg-(--status-risk-bg) p-3 text-sm"
        >
          <p className="font-semibold">{state.message}</p>
          <CorrelationId value={state.correlationId} />
          <button type="button" className="btn-secondary text-xs" onClick={reload}>
            Thử lại
          </button>
        </div>
      ) : items.length === 0 ? (
        <p data-testid="support-request-log-empty" className="text-sm text-(--text-secondary)">
          Ship Dễ hỗ trợ chưa gửi yêu cầu nào vào cửa hàng của bạn.
        </p>
      ) : (
        <>
          <div className="overflow-x-auto">
            <table
              aria-labelledby="support-request-log-heading"
              className="w-full min-w-max text-sm"
            >
              <thead className="text-(--text-secondary)">
                <tr>
                  <th scope="col" className="pb-2 pr-3 text-left">
                    Thời điểm
                  </th>
                  <th scope="col" className="pb-2 px-2 text-left">
                    Thao tác
                  </th>
                  <th scope="col" className="pb-2 px-2 text-left">
                    Màn hình (API)
                  </th>
                  <th scope="col" className="pb-2 px-2 text-left">
                    Kết quả
                  </th>
                  <th scope="col" className="pb-2 px-2 text-left">
                    Quyền hỗ trợ
                  </th>
                  <th scope="col" className="pb-2 pl-2 text-left">
                    Nhân viên
                  </th>
                </tr>
              </thead>
              <tbody>
                {items.map((event) => (
                  <tr key={event.id} className="border-t border-(--border-subtle)">
                    <th scope="row" className="py-2.5 pr-3 text-left font-normal tabular-nums">
                      {formatDateTime(event.occurred_at)}
                    </th>
                    <td className="py-2.5 px-2">
                      {event.method ? `${METHOD_LABELS[event.method]} (${event.method})` : '—'}
                    </td>
                    <td className="py-2.5 px-2 font-mono text-xs">{event.route_template ?? '—'}</td>
                    <td className="py-2.5 px-2">
                      {event.outcome === 'DENIED_READ_ONLY' ? (
                        <span className="inline-flex rounded-full border border-(--status-risk-border) bg-(--status-risk-bg) px-2 py-0.5 text-xs font-semibold text-(--status-risk-text)">
                          Bị chặn (chỉ xem)
                        </span>
                      ) : event.outcome === 'ADMITTED' ? (
                        <span className="inline-flex rounded-full border border-(--status-ok-border) bg-(--status-ok-bg) px-2 py-0.5 text-xs font-semibold text-(--status-ok-text)">
                          Được phép
                        </span>
                      ) : (
                        '—'
                      )}
                    </td>
                    <td className="py-2.5 px-2 font-mono text-xs">
                      {shortId(event.support_grant_id)}
                    </td>
                    <td className="py-2.5 pl-2 font-mono text-xs">{shortId(event.actor_id)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {state.kind === 'error' && (
            <div role="alert" className="space-y-1 text-sm text-(--status-risk-text)">
              <p>{state.message}</p>
              <CorrelationId value={state.correlationId} />
            </div>
          )}
          {hasMore && (
            <div className="flex justify-center">
              <button
                type="button"
                className="btn-secondary text-sm"
                disabled={busy}
                aria-busy={busy}
                onClick={loadMore}
              >
                {busy ? 'Đang tải…' : 'Xem thêm'}
              </button>
            </div>
          )}
        </>
      )}
    </section>
  );
}

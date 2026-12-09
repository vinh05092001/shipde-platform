'use client';

import type { ShipmentTracking } from '@shipde/contracts';
import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  CorrelationId,
  ErrorPanel,
  ForbiddenPanel,
  LoadingPanel,
} from '@/components/notifications/StatePanels';
import { type SessionInvalid, SessionScreen } from '@/features/cod-ledger/SessionScreen';
import { beginLedgerSession, isCurrentSession } from '@/features/cod-ledger/session-end';
import {
  ageText,
  CARRIER_LABEL,
  FRESHNESS_BADGE,
  formatTime,
  freshnessNote,
  STATUS_LABEL,
} from '@/features/tracking/labels';
import { TrackingTimeline } from '@/features/tracking/TrackingTimeline';
import { CARRIERS, type TrackingRead } from '@/features/tracking/tracking-api';
import {
  buildWaybillLookupQuery,
  DEFAULT_EVENTS_PAGE_LIMIT,
  fetchOlderTrackingEvents,
  fetchTrackingByWaybill,
  type TrackingEventItem,
  type WaybillCarrierFilter,
  type WaybillLookupQuery,
  WaybillTrackingError,
} from './waybill-tracking-api';

const FORBIDDEN_LINKS = [{ href: '/dashboard', label: 'Về trang tổng quan' }];

type ViewState =
  | { kind: 'idle' }
  | { kind: 'loading' }
  | { kind: 'forbidden'; correlationId: string | null }
  | { kind: 'not-found'; waybill: string; correlationId: string | null }
  | { kind: 'error'; message: string; correlationId: string | null }
  | {
      kind: 'ready';
      read: TrackingRead;
      events: TrackingEventItem[];
      nextCursor: string | null;
      hasMore: boolean;
      loadingMore: boolean;
      moreError: { message: string; correlationId: string | null } | null;
    };

function mergeEvents(
  existing: TrackingEventItem[],
  incoming: TrackingEventItem[]
): TrackingEventItem[] {
  const seen = new Set(existing.map((ev) => ev.id.toLowerCase()));
  const merged = [...existing];
  for (const ev of incoming) {
    const key = ev.id.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      merged.push(ev);
    }
  }
  return merged;
}

function initialLookupOf(initialWaybill?: string): WaybillLookupQuery | null {
  if (!initialWaybill) return null;
  const built = buildWaybillLookupQuery({ waybill: initialWaybill, carrier: '' });
  return 'query' in built ? built.query : null;
}

function WaybillTrackingContent({
  token,
  initialWaybill,
  onSessionInvalid,
}: {
  token: string;
  initialWaybill?: string;
  onSessionInvalid: SessionInvalid;
}) {
  const initialQuery = initialLookupOf(initialWaybill);
  const [waybillInput, setWaybillInput] = useState(initialWaybill ?? '');
  const [carrier, setCarrier] = useState<WaybillCarrierFilter>('');
  const [formError, setFormError] = useState<{ message: string; field: string } | null>(() => {
    if (!initialWaybill || initialQuery) return null;
    const built = buildWaybillLookupQuery({ waybill: initialWaybill, carrier: '' });
    return 'error' in built ? { message: built.error, field: 'waybill-code-input' } : null;
  });
  const [view, setView] = useState<ViewState>(() =>
    initialQuery ? { kind: 'loading' } : { kind: 'idle' }
  );

  const lastQueryRef = useRef<WaybillLookupQuery | null>(initialQuery);
  const abortRef = useRef<AbortController | null>(null);
  const moreAbortRef = useRef<AbortController | null>(null);

  const executeLookup = useCallback(
    async (query: WaybillLookupQuery) => {
      abortRef.current?.abort();
      moreAbortRef.current?.abort();
      const ctrl = new AbortController();
      abortRef.current = ctrl;
      const session = beginLedgerSession(token);
      lastQueryRef.current = query;

      try {
        const read = await fetchTrackingByWaybill(query, ctrl.signal);
        if (!isCurrentSession(session)) return;
        const oldest = read.tracking.events.at(-1)?.id ?? null;
        const hasMore = read.tracking.events_truncated && oldest !== null;
        setView({
          kind: 'ready',
          read,
          events: read.tracking.events,
          nextCursor: hasMore ? oldest : null,
          hasMore,
          loadingMore: false,
          moreError: null,
        });
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        if (!isCurrentSession(session)) return;
        if (err instanceof WaybillTrackingError) {
          if (err.kind === 'session' || err.kind === 'stale-session') {
            onSessionInvalid(session, err.correlationId);
            return;
          }
          if (err.kind === 'forbidden') {
            setView({ kind: 'forbidden', correlationId: err.correlationId });
            return;
          }
          if (err.kind === 'not-found') {
            setView({
              kind: 'not-found',
              waybill: query.waybill,
              correlationId: err.correlationId,
            });
            return;
          }
          setView({ kind: 'error', message: err.message, correlationId: err.correlationId });
          return;
        }
        setView({
          kind: 'error',
          message: 'Hệ thống tra cứu hành trình tạm thời không phản hồi.',
          correlationId: null,
        });
      }
    },
    [onSessionInvalid, token]
  );

  useEffect(() => {
    const query = initialLookupOf(initialWaybill);
    if (!query) return;
    void executeLookup(query);
    return () => {
      abortRef.current?.abort();
      moreAbortRef.current?.abort();
    };
  }, [executeLookup, initialWaybill]);

  const handleSubmit = useCallback(
    (event: React.FormEvent) => {
      event.preventDefault();
      setFormError(null);
      const built = buildWaybillLookupQuery({ waybill: waybillInput, carrier });
      if ('error' in built) {
        // Only an unknown carrier code concerns the select; every other problem is the waybill.
        const field =
          built.error === 'Hãng vận chuyển không hợp lệ.'
            ? 'waybill-carrier-select'
            : 'waybill-code-input';
        setFormError({ message: built.error, field });
        document.getElementById(field)?.focus();
        return;
      }
      setView({ kind: 'loading' });
      void executeLookup(built.query);
    },
    [carrier, executeLookup, waybillInput]
  );

  const handleRefresh = useCallback(() => {
    if (!lastQueryRef.current) return;
    setView({ kind: 'loading' });
    void executeLookup(lastQueryRef.current);
  }, [executeLookup]);

  const handleLoadMore = useCallback(async () => {
    if (view.kind !== 'ready' || !view.hasMore || !view.nextCursor || view.loadingMore) return;
    moreAbortRef.current?.abort();
    const ctrl = new AbortController();
    moreAbortRef.current = ctrl;
    const session = beginLedgerSession(token);
    const shipmentId = view.read.tracking.shipment_id;
    const cursor = view.nextCursor;

    setView((prev) =>
      prev.kind === 'ready' ? { ...prev, loadingMore: true, moreError: null } : prev
    );

    try {
      const older = await fetchOlderTrackingEvents(
        shipmentId,
        cursor,
        DEFAULT_EVENTS_PAGE_LIMIT,
        ctrl.signal
      );
      if (!isCurrentSession(session)) return;
      setView((prev) => {
        if (prev.kind !== 'ready' || prev.read.tracking.shipment_id !== shipmentId) return prev;
        return {
          ...prev,
          events: mergeEvents(prev.events, older.page.events),
          nextCursor: older.page.next_cursor,
          hasMore: older.page.next_cursor !== null,
          loadingMore: false,
          moreError: null,
        };
      });
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
      if (!isCurrentSession(session)) return;
      if (err instanceof WaybillTrackingError) {
        if (err.kind === 'session' || err.kind === 'stale-session') {
          onSessionInvalid(session, err.correlationId);
          return;
        }
        setView((prev) =>
          prev.kind === 'ready'
            ? {
                ...prev,
                loadingMore: false,
                moreError: { message: err.message, correlationId: err.correlationId },
              }
            : prev
        );
        return;
      }
      setView((prev) =>
        prev.kind === 'ready'
          ? {
              ...prev,
              loadingMore: false,
              moreError: {
                message: 'Không tải thêm được sự kiện hành trình cũ hơn.',
                correlationId: null,
              },
            }
          : prev
      );
    }
  }, [onSessionInvalid, token, view]);

  const mergedTracking: ShipmentTracking | null =
    view.kind === 'ready'
      ? {
          ...view.read.tracking,
          events: view.events,
          events_truncated: view.hasMore,
        }
      : null;

  /** The field a rejected lookup names is marked invalid and tied to the message. */
  const markInvalid = (field: string) =>
    formError?.field === field
      ? ({ 'aria-invalid': true, 'aria-describedby': 'waybill-form-error' } as const)
      : {};
  const clearInvalid = (field: string) => {
    if (formError?.field === field) setFormError(null);
  };

  return (
    <div className="space-y-6">
      <section
        aria-labelledby="waybill-lookup-heading"
        className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs"
      >
        <h2 id="waybill-lookup-heading" className="text-base font-semibold text-slate-900">
          Tra cứu hành trình theo mã vận đơn
        </h2>
        <p className="mt-1 text-xs text-slate-600">
          Hệ thống tự chuẩn hoá mã vận đơn (xoá khoảng trắng, viết hoa) và chỉ tìm trong phạm vi cửa
          hàng, chi nhánh và kho bạn được cấp quyền.
        </p>

        <form onSubmit={handleSubmit} className="mt-4 space-y-4" noValidate>
          <div className="grid gap-4 sm:grid-cols-3">
            <div className="sm:col-span-2">
              <label
                htmlFor="waybill-code-input"
                className="block text-sm font-medium text-slate-700"
              >
                Mã vận đơn
              </label>
              <input
                id="waybill-code-input"
                type="text"
                value={waybillInput}
                {...markInvalid('waybill-code-input')}
                onChange={(e) => {
                  clearInvalid('waybill-code-input');
                  setWaybillInput(e.target.value);
                }}
                placeholder="Ví dụ: GHN-2026-000123"
                autoComplete="off"
                spellCheck={false}
                className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm text-slate-900"
              />
            </div>

            <div>
              <label
                htmlFor="waybill-carrier-select"
                className="block text-sm font-medium text-slate-700"
              >
                Hãng vận chuyển (tuỳ chọn)
              </label>
              <select
                id="waybill-carrier-select"
                value={carrier}
                {...markInvalid('waybill-carrier-select')}
                onChange={(e) => {
                  clearInvalid('waybill-carrier-select');
                  setCarrier(e.target.value as WaybillCarrierFilter);
                }}
                className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900"
              >
                <option value="">Tất cả hãng</option>
                {CARRIERS.map((code) => (
                  <option key={code} value={code}>
                    {CARRIER_LABEL[code]}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {formError ? (
            <p id="waybill-form-error" role="alert" className="text-sm font-medium text-rose-700">
              {formError.message}
            </p>
          ) : null}

          <button
            type="submit"
            disabled={view.kind === 'loading'}
            className="inline-flex items-center justify-center rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50"
          >
            Tra cứu hành trình
          </button>
        </form>
      </section>

      {view.kind === 'loading' ? <LoadingPanel label="Đang tải hành trình vận đơn..." /> : null}

      {view.kind === 'forbidden' ? (
        <ForbiddenPanel
          message="Vai trò của bạn chưa được cấp quyền theo dõi vận đơn và ngoại lệ (shipment:track_exceptions)."
          correlationId={view.correlationId}
          links={FORBIDDEN_LINKS}
        />
      ) : null}

      {view.kind === 'not-found' ? (
        <section
          role="alert"
          data-testid="waybill-not-found"
          className="space-y-2 rounded-xl border border-amber-200 bg-amber-50 p-5 text-sm text-amber-950"
        >
          <h2 className="text-base font-semibold">Không tìm thấy vận đơn</h2>
          <p>
            Không có vận đơn <span className="font-mono font-semibold">{view.waybill}</span> thuộc
            cửa hàng hiện tại, khớp hãng đã chọn hoặc nằm trong phạm vi chi nhánh, kho bạn được xem.
          </p>
          <CorrelationId value={view.correlationId} />
        </section>
      ) : null}

      {view.kind === 'error' ? (
        <ErrorPanel
          title="Không tải được hành trình vận đơn"
          error={{ message: view.message, correlationId: view.correlationId }}
          onRetry={handleRefresh}
        />
      ) : null}

      {view.kind === 'ready' && mergedTracking ? (
        <section
          aria-labelledby="waybill-result-heading"
          data-testid="waybill-tracking-result"
          className="space-y-5 rounded-xl border border-slate-200 bg-white p-5 shadow-xs"
        >
          <div className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-200 pb-4">
            <div className="space-y-1">
              <h2 id="waybill-result-heading" className="text-lg font-semibold text-slate-900">
                {CARRIER_LABEL[mergedTracking.carrier_code]} ·{' '}
                <span data-testid="waybill-tracking-code" className="font-mono break-all">
                  {mergedTracking.tracking_code}
                </span>
              </h2>
              <p className="text-xs text-slate-600">
                Mã đơn hàng: <code className="font-mono break-all">{mergedTracking.order_id}</code>
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <button
                type="button"
                onClick={handleRefresh}
                className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-800 hover:bg-slate-50"
              >
                Làm mới
              </button>
              <Link
                href={`/shipments/${mergedTracking.shipment_id}/tracking`}
                className="text-xs font-medium text-sky-700 underline hover:text-sky-900"
              >
                Mở trang chi tiết vận đơn →
              </Link>
            </div>
          </div>

          <dl className="grid gap-4 sm:grid-cols-3" data-testid="waybill-tracking-summary">
            <div className="rounded-lg border border-slate-200 bg-slate-50 p-4">
              <dt className="text-xs font-medium text-slate-500">Trạng thái hiện tại</dt>
              <dd className="mt-1 text-base font-semibold text-slate-900">
                {STATUS_LABEL[mergedTracking.current_status]}
              </dd>
              <dd className="mt-1 text-xs text-slate-600">
                {mergedTracking.current_status_at
                  ? `Theo sự kiện lúc ${formatTime(mergedTracking.current_status_at)}`
                  : 'Theo trạng thái lưu trên vận đơn'}
              </dd>
              {mergedTracking.recorded_status !== mergedTracking.current_status ? (
                <dd
                  data-testid="waybill-recorded-mismatch"
                  className="mt-1 text-xs font-medium text-amber-800"
                >
                  Trạng thái lưu trên vận đơn: {STATUS_LABEL[mergedTracking.recorded_status]}
                </dd>
              ) : null}
            </div>

            <div className="rounded-lg border border-slate-200 bg-slate-50 p-4">
              <dt className="text-xs font-medium text-slate-500">Độ mới thông tin</dt>
              <dd className="mt-1">
                <span
                  data-testid="waybill-freshness-badge"
                  className={`${FRESHNESS_BADGE[mergedTracking.freshness.state].className} rounded px-2 py-0.5 text-xs`}
                >
                  {FRESHNESS_BADGE[mergedTracking.freshness.state].label}
                </span>
              </dd>
              <dd className="mt-1 text-xs text-slate-600">{freshnessNote(mergedTracking)}</dd>
            </div>

            <div className="rounded-lg border border-slate-200 bg-slate-50 p-4">
              <dt className="text-xs font-medium text-slate-500">Tin gần nhất từ hãng</dt>
              <dd className="mt-1 text-sm font-medium tabular-nums text-slate-900">
                {mergedTracking.freshness.last_received_at
                  ? `${formatTime(mergedTracking.freshness.last_received_at)} · ${ageText(
                      mergedTracking.freshness.last_received_at,
                      view.read.evaluatedAt
                    )}`
                  : 'Chưa nhận'}
              </dd>
              <dd className="mt-1 text-xs text-slate-500">
                Kiểm tra lúc{' '}
                <span className="tabular-nums">{formatTime(view.read.evaluatedAt)}</span> (giờ Việt
                Nam)
              </dd>
            </div>
          </dl>

          <div className="space-y-3 border-t border-slate-200 pt-4">
            <h3 className="text-sm font-semibold text-slate-900">Lịch sử hành trình</h3>
            <TrackingTimeline tracking={mergedTracking} />

            {view.moreError ? (
              <div
                role="alert"
                data-testid="waybill-load-more-error"
                className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-xs text-rose-900"
              >
                <p className="font-medium">{view.moreError.message}</p>
                <CorrelationId value={view.moreError.correlationId} />
              </div>
            ) : null}

            {view.hasMore ? (
              <div>
                <button
                  type="button"
                  data-testid="waybill-load-more"
                  disabled={view.loadingMore}
                  onClick={() => void handleLoadMore()}
                  className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-900 hover:bg-slate-50 disabled:opacity-50"
                >
                  {view.loadingMore ? 'Đang tải thêm sự kiện…' : 'Tải thêm sự kiện cũ hơn'}
                </button>
              </div>
            ) : null}
          </div>

          <CorrelationId value={view.read.correlationId} />
        </section>
      ) : null}
    </div>
  );
}

export function WaybillTrackingPanel({ initialWaybill }: { initialWaybill?: string }) {
  return (
    <SessionScreen
      title="Tra cứu hành trình theo mã vận đơn"
      intro="Xem trạng thái hiện tại, thời điểm cập nhật và lịch sử sự kiện từ hãng vận chuyển theo mã vận đơn của cửa hàng."
    >
      {(token, onSessionInvalid) => (
        <WaybillTrackingContent
          token={token}
          initialWaybill={initialWaybill}
          onSessionInvalid={onSessionInvalid}
        />
      )}
    </SessionScreen>
  );
}

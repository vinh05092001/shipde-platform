'use client';

import { RefreshCw, Search } from 'lucide-react';
import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import { CorrelationId, ErrorPanel, ForbiddenPanel } from '@/components/notifications/StatePanels';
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
import { DeliveryTimeline, DeliverySkeleton } from '@/features/tracking/DeliveryTimeline';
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

function lookupLocation() {
  const entry: unknown = window.history.state?.waybillLookupEntry;
  return {
    entry: typeof entry === 'string' ? entry : null,
    search: window.location.search,
  };
}

const WAYBILL_FIELD = 'waybill-code-input';
const CARRIER_FIELD = 'waybill-carrier-select';

/** Only an unknown carrier code concerns the select; every other problem is the waybill. */
function rejectedField(message: string): { message: string; field: string } {
  return {
    message,
    field: message === 'Hãng vận chuyển không hợp lệ.' ? CARRIER_FIELD : WAYBILL_FIELD,
  };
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
    return 'error' in built ? { message: built.error, field: WAYBILL_FIELD } : null;
  });
  const [view, setView] = useState<ViewState>(() =>
    initialQuery ? { kind: 'loading' } : { kind: 'idle' }
  );

  // Typed codes stay in memory for this mounted session. History stores only an opaque entry ID.
  const submittedWaybills = useRef(new Map<string, string>());
  const appliedLocation = useRef<ReturnType<typeof lookupLocation> | null>(null);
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
        if (ctrl.signal.aborted || !isCurrentSession(session)) return;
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
        if (ctrl.signal.aborted || !isCurrentSession(session)) return;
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
    function readLocation(location: ReturnType<typeof lookupLocation>) {
      appliedLocation.current = location;
      abortRef.current?.abort();
      moreAbortRef.current?.abort();
      const params = new URLSearchParams(location.search);
      const submitted = location.entry ? submittedWaybills.current.get(location.entry) : undefined;
      const code = submitted ?? initialWaybill ?? '';
      const scope = CARRIERS.find((value) => value === params.get('carrier')) ?? '';
      setWaybillInput(code);
      setCarrier(scope);
      const built = buildWaybillLookupQuery({ waybill: code, carrier: scope });
      if (!code || 'error' in built) {
        setFormError(code && 'error' in built ? rejectedField(built.error) : null);
        setView({ kind: 'idle' });
        lastQueryRef.current = null;
        return;
      }
      setFormError(null);
      setView({ kind: 'loading' });
      void executeLookup(built.query);
    }
    function restoreSearch() {
      const location = lookupLocation();
      const applied = appliedLocation.current;
      if (location.entry !== applied?.entry || location.search !== applied?.search)
        readLocation(location);
    }
    readLocation(lookupLocation());
    window.addEventListener('popstate', restoreSearch);
    return () => {
      window.removeEventListener('popstate', restoreSearch);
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
        const rejected = rejectedField(built.error);
        setFormError(rejected);
        document.getElementById(rejected.field)?.focus();
        return;
      }
      const url = new URL(window.location.href);
      url.searchParams.delete('waybill');
      if (carrier) url.searchParams.set('carrier', carrier);
      else url.searchParams.delete('carrier');
      if (
        url.href !== window.location.href ||
        built.query.waybill !== lastQueryRef.current?.waybill
      ) {
        const entry = crypto.getRandomValues(new Uint32Array(4)).join('-');
        window.history.pushState({ waybillLookupEntry: entry }, '', url);
        submittedWaybills.current.set(entry, built.query.waybill);
        appliedLocation.current = { entry, search: url.search };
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
      if (ctrl.signal.aborted || !isCurrentSession(session)) return;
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
      if (ctrl.signal.aborted || !isCurrentSession(session)) return;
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

  const tracking = view.kind === 'ready' ? view.read.tracking : null;

  /** The field a rejected lookup names is marked invalid and tied to the message (#1388). */
  const markInvalid = (field: string) =>
    formError?.field === field
      ? ({ 'aria-invalid': true, 'aria-describedby': 'waybill-form-error' } as const)
      : {};
  const clearInvalid = (field: string) => {
    if (formError?.field === field) setFormError(null);
  };

  return (
    <div className="mx-auto max-w-3xl space-y-4">
      {view.kind === 'ready' && tracking && (
        <section
          data-testid="waybill-tracking-result"
          aria-labelledby="waybill-result-heading"
          className="modern-card border-t-4 border-t-(--primary) p-5 sm:p-6"
        >
          <div data-testid="waybill-tracking-summary">
            <div className="flex items-center justify-between gap-3">
              <span
                data-testid="waybill-freshness-badge"
                title={freshnessNote(tracking)}
                className={FRESHNESS_BADGE[tracking.freshness.state].className}
              >
                {FRESHNESS_BADGE[tracking.freshness.state].label}
              </span>
              <button
                type="button"
                className="btn-secondary"
                onClick={handleRefresh}
                aria-label="Làm mới"
              >
                <RefreshCw size={16} />
              </button>
            </div>
            <h2
              id="waybill-result-heading"
              className="mt-3 text-3xl font-bold tracking-tight sm:text-4xl"
            >
              {STATUS_LABEL[tracking.current_status]}
            </h2>
            <div className="mt-1 text-sm text-(--text-secondary)">
              {tracking.current_status_at ? (
                <time dateTime={tracking.current_status_at}>
                  {formatTime(tracking.current_status_at)}
                </time>
              ) : (
                'Chưa nhận tin từ hãng'
              )}
              {tracking.freshness.last_received_at && (
                <span title={formatTime(tracking.freshness.last_received_at)}>
                  {' '}
                  · Nhận tin {ageText(tracking.freshness.last_received_at, view.read.evaluatedAt)}
                </span>
              )}
            </div>
            {tracking.recorded_status !== tracking.current_status && (
              <p
                data-testid="waybill-recorded-mismatch"
                className="mt-1 text-xs text-(--status-warn-text)"
              >
                Trạng thái đã lưu · {STATUS_LABEL[tracking.recorded_status]}
              </p>
            )}
          </div>
          <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-(--border-subtle) pt-3 text-sm">
            <span className="min-w-0 break-all">
              <strong>{CARRIER_LABEL[tracking.carrier_code]}</strong> ·{' '}
              <span className="font-mono" data-testid="waybill-tracking-code">
                {tracking.tracking_code}
              </span>
            </span>
            <Link
              href={`/shipments/${tracking.shipment_id}/tracking`}
              className="font-semibold text-(--primary) underline"
            >
              Xem vận đơn
            </Link>
          </div>
        </section>
      )}
      <form
        onSubmit={handleSubmit}
        className="modern-card grid items-end gap-3 p-5 sm:grid-cols-4"
        noValidate
      >
        <div className="sm:col-span-2">
          <label
            htmlFor="waybill-code-input"
            className="block text-sm font-medium text-(--text-secondary)"
          >
            Mã vận đơn
          </label>
          <input
            id="waybill-code-input"
            type="text"
            value={waybillInput}
            {...markInvalid(WAYBILL_FIELD)}
            onChange={(e) => {
              setWaybillInput(e.target.value);
              clearInvalid(WAYBILL_FIELD);
            }}
            placeholder="Ví dụ: GHN-2026-000123"
            autoComplete="off"
            spellCheck={false}
            className="modern-input mt-1 block w-full min-w-0 font-mono"
          />
        </div>

        <div>
          <label
            htmlFor="waybill-carrier-select"
            className="block text-sm font-medium text-(--text-secondary)"
          >
            Hãng vận chuyển
          </label>
          <select
            id="waybill-carrier-select"
            value={carrier}
            {...markInvalid(CARRIER_FIELD)}
            onChange={(e) => {
              clearInvalid(CARRIER_FIELD);
              setCarrier(e.target.value as WaybillCarrierFilter);
            }}
            className="modern-input mt-1 block w-full min-w-0"
          >
            <option value="">Tất cả hãng</option>
            {CARRIERS.map((code) => (
              <option key={code} value={code}>
                {CARRIER_LABEL[code]}
              </option>
            ))}
          </select>
        </div>
        <button
          type="submit"
          disabled={view.kind === 'loading'}
          className="btn-primary inline-flex items-center justify-center gap-2"
        >
          <Search size={16} aria-hidden="true" />
          Tra vận đơn
        </button>
        {formError && (
          <p
            id="waybill-form-error"
            role="alert"
            className="text-sm text-(--status-risk-text) sm:col-span-4"
          >
            {formError.message}
          </p>
        )}
      </form>
      {view.kind === 'loading' && <DeliverySkeleton />}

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
          className="space-y-2 rounded-xl border border-(--status-warn-border) bg-(--status-warn-bg) p-5 text-sm text-(--status-warn-text)"
        >
          <h2 className="text-base font-semibold">Không tìm thấy vận đơn</h2>
          <p>
            Kiểm tra mã <span className="font-mono font-semibold break-all">{view.waybill}</span> và
            hãng vận chuyển rồi tìm lại.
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

      {view.kind === 'ready' && tracking && (
        <DeliveryTimeline
          events={view.events.map((event) => ({
            id: event.id,
            occurred_at: event.occurred_at,
            status: event.normalized_status,
          }))}
          empty="Chưa có sự kiện hành trình nào."
        >
          {view.moreError ? (
            <div
              role="alert"
              data-testid="waybill-load-more-error"
              className="rounded-lg border border-(--status-risk-border) bg-(--status-risk-bg) px-4 py-3 text-xs text-(--status-risk-text)"
            >
              <p className="font-medium">{view.moreError.message}</p>
              <CorrelationId value={view.moreError.correlationId} />
            </div>
          ) : null}

          {view.hasMore ? (
            <div className="mt-4">
              <button
                type="button"
                data-testid="waybill-load-more"
                disabled={view.loadingMore}
                onClick={() => void handleLoadMore()}
                className="btn-secondary"
              >
                {view.loadingMore ? 'Đang tải thêm sự kiện…' : 'Xem mốc cũ'}
              </button>
            </div>
          ) : null}
        </DeliveryTimeline>
      )}
    </div>
  );
}

export function WaybillTrackingPanel({ initialWaybill }: { initialWaybill?: string }) {
  return (
    <SessionScreen title="Tra vận đơn" compact>
      {(token, onSessionInvalid) => (
        <WaybillTrackingContent
          key={token}
          token={token}
          initialWaybill={initialWaybill}
          onSessionInvalid={onSessionInvalid}
        />
      )}
    </SessionScreen>
  );
}

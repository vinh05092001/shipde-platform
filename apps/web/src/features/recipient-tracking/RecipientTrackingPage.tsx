'use client';

import type { RecipientTracking, RecipientTrackingResponse } from '@shipde/contracts';
import { useEffect, useState } from 'react';
import { CARRIER_LABEL, FRESHNESS_BADGE, STATUS_LABEL, formatTime } from '../tracking/labels';
import { DeliveryTimeline, DeliverySkeleton } from '../tracking/DeliveryTimeline';
import { RefreshCw } from 'lucide-react';
import { RecipientActionForm } from './RecipientActionForm';

const api = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';

type State =
  | { kind: 'loading' | 'unavailable' | 'forbidden' | 'limited' | 'error' }
  | { kind: 'ready'; tracking: RecipientTracking; refreshError?: string };

function validTimeline(data: RecipientTracking) {
  return (
    typeof data?.carrier_code === 'string' &&
    Object.hasOwn(CARRIER_LABEL, data.carrier_code) &&
    typeof data.current_status === 'string' &&
    Object.hasOwn(STATUS_LABEL, data.current_status) &&
    typeof data.freshness === 'string' &&
    Object.hasOwn(FRESHNESS_BADGE, data.freshness) &&
    typeof data.tracking_code_masked === 'string' &&
    /^(?:\*{0,8}|\*{5,}.{4})$/su.test(data.tracking_code_masked) &&
    (data.current_status_at === null || typeof data.current_status_at === 'string') &&
    typeof data.link_expires_at === 'string' &&
    typeof data.events_truncated === 'boolean' &&
    Array.isArray(data.events) &&
    data.events.length <= 50 &&
    data.events.every(
      (event) =>
        typeof event?.status === 'string' &&
        Object.hasOwn(STATUS_LABEL, event.status) &&
        typeof event.occurred_at === 'string'
    )
  );
}

async function readTracking(token: string, signal: AbortSignal): Promise<State> {
  const response = await fetch(api + '/api/v1/recipient-tracking/' + token, {
    cache: 'no-store',
    credentials: 'omit',
    redirect: 'error',
    referrerPolicy: 'no-referrer',
    signal,
  });
  if (response.status === 404) return { kind: 'unavailable' };
  if (response.status === 401 || response.status === 403) return { kind: 'forbidden' };
  if (response.status === 429) return { kind: 'limited' };
  if (!response.ok) return { kind: 'error' };
  const { data } = (await response.json()) as RecipientTrackingResponse;
  return validTimeline(data) ? { kind: 'ready', tracking: data } : { kind: 'error' };
}

const message = {
  unavailable: ['Liên kết không còn hiệu lực', 'Hãy liên hệ nơi gửi hàng để xin liên kết mới.'],
  forbidden: ['Không thể mở liên kết', 'Hãy liên hệ nơi gửi hàng để được hỗ trợ.'],
  limited: ['Đã có quá nhiều lượt xem', 'Vui lòng đợi một phút rồi thử lại.'],
  error: ['Chưa thể tải hành trình', 'Kiểm tra kết nối và thử lại.'],
};

function Overview({
  tracking,
  refresh,
  busy,
}: {
  tracking: RecipientTracking;
  refresh: () => void;
  busy: boolean;
}) {
  const badge = FRESHNESS_BADGE[tracking.freshness];
  return (
    <>
      <section
        className="modern-card border-t-4 border-t-(--primary) p-5 sm:p-7"
        aria-labelledby="recipient-current"
      >
        <div className="flex items-center justify-between gap-2">
          <span className={badge.className}>{badge.label}</span>
          <button
            type="button"
            className="btn-secondary"
            aria-label="Cập nhật đơn"
            disabled={busy}
            onClick={refresh}
          >
            <RefreshCw size={16} />
          </button>
        </div>
        <h2 id="recipient-current" className="mt-3 text-3xl font-bold tracking-tight sm:text-4xl">
          {STATUS_LABEL[tracking.current_status]}
        </h2>
        {tracking.current_status_at && (
          <time
            className="mt-1 block text-sm text-(--text-secondary)"
            dateTime={tracking.current_status_at}
          >
            {formatTime(tracking.current_status_at)}
          </time>
        )}
        <div className="mt-4 flex flex-wrap gap-2 border-t border-(--border-subtle) pt-3 text-sm">
          <strong>{CARRIER_LABEL[tracking.carrier_code]}</strong>
          <span className="font-mono" aria-label="Mã vận đơn">
            {tracking.tracking_code_masked || '—'}
          </span>
        </div>
      </section>
      <DeliveryTimeline
        events={tracking.events.map((event, index) => ({ ...event, id: String(index) }))}
        empty="Chưa có mốc vận chuyển."
      >
        {tracking.events_truncated && (
          <p className="mt-3 text-xs text-(--text-secondary)">Chỉ hiện các mốc gần nhất.</p>
        )}
      </DeliveryTimeline>
      <p className="text-sm text-(--text-secondary)">
        Liên kết hết hạn lúc{' '}
        <time dateTime={tracking.link_expires_at}>{formatTime(tracking.link_expires_at)}</time>.
      </p>
    </>
  );
}

export function RecipientTrackingPage({ token }: { token: string | null }) {
  const [state, setState] = useState<State>({ kind: token ? 'loading' : 'unavailable' });
  const [refreshing, setRefreshing] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!token) return;
    const controller = new AbortController();
    // React Strict Mode discards its first setup before the request starts.
    queueMicrotask(() => {
      if (controller.signal.aborted) return;
      void readTracking(token, controller.signal)
        .catch((): State => ({ kind: 'error' }))
        .then((result) => {
          if (!controller.signal.aborted) {
            setState((previous) => {
              if (previous.kind === 'unavailable') return previous;
              if (
                previous.kind === 'ready' &&
                (result.kind === 'error' || result.kind === 'limited')
              ) {
                return { ...previous, refreshError: message[result.kind].join('. ') };
              }
              return result;
            });
            setRefreshing(false);
          }
        });
    });
    return () => controller.abort();
  }, [token, attempt]);

  function retry() {
    if (state.kind === 'ready') setRefreshing(true);
    else setState({ kind: 'loading' });
    setAttempt((value) => value + 1);
  }

  return (
    <main className="mx-auto grid max-w-2xl gap-5 px-4 py-8 sm:px-6 sm:py-8">
      <header>
        <h1 className="text-2xl font-bold">Theo dõi đơn</h1>
      </header>
      {state.kind === 'ready' ? (
        <>
          {state.refreshError && (
            <p role="alert" className="text-sm text-(--status-warn-text)">
              {state.refreshError}
            </p>
          )}
          <Overview tracking={state.tracking} refresh={retry} busy={refreshing} />
          {token &&
            ['PICKING', 'IN_TRANSIT', 'OUT_FOR_DELIVERY'].includes(
              state.tracking.current_status
            ) && (
              <RecipientActionForm
                token={token}
                onExpired={() => setState({ kind: 'unavailable' })}
              />
            )}
        </>
      ) : state.kind === 'loading' ? (
        <DeliverySkeleton />
      ) : (
        <section className="modern-card p-5">
          <div role="status">
            <h2 className="text-lg font-semibold">{message[state.kind][0]}</h2>
            <p className="mt-2 text-sm text-(--text-secondary)">{message[state.kind][1]}</p>
          </div>
          {(state.kind === 'error' || state.kind === 'limited') && (
            <button type="button" className="btn-primary mt-4" onClick={retry}>
              Thử lại
            </button>
          )}
        </section>
      )}
    </main>
  );
}

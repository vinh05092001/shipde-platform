'use client';

import type { RecipientTracking, RecipientTrackingResponse } from '@shipde/contracts';
import { useEffect, useState } from 'react';
import { CARRIER_LABEL, FRESHNESS_BADGE, STATUS_LABEL, formatTime } from '../tracking/labels';
import { RecipientActionForm } from './RecipientActionForm';

const api = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';

type State =
  | { kind: 'loading' | 'unavailable' | 'forbidden' | 'limited' | 'error' }
  | { kind: 'ready'; tracking: RecipientTracking };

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

function Overview({ tracking }: { tracking: RecipientTracking }) {
  const badge = FRESHNESS_BADGE[tracking.freshness];
  return (
    <>
      <section className="modern-card p-5 sm:p-7" aria-labelledby="recipient-current">
        <p className={badge.className}>{badge.label}</p>
        <h2 id="recipient-current" className="mt-3 text-2xl font-semibold">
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
        <dl className="mt-5 grid gap-4 border-t border-(--border-default) pt-4 sm:grid-cols-2">
          <div>
            <dt className="text-sm text-(--text-secondary)">Hãng vận chuyển</dt>
            <dd className="font-medium">{CARRIER_LABEL[tracking.carrier_code]}</dd>
          </div>
          <div>
            <dt className="text-sm text-(--text-secondary)">Mã vận đơn đã che</dt>
            <dd className="break-all font-medium">{tracking.tracking_code_masked || '—'}</dd>
          </div>
        </dl>
      </section>
      <section className="modern-card p-5 sm:p-7" aria-labelledby="recipient-timeline">
        <h2 id="recipient-timeline" className="mb-4 text-lg font-semibold">
          Lịch sử vận chuyển
        </h2>
        {tracking.events.length ? (
          <ol aria-labelledby="recipient-timeline" className="divide-y divide-(--border-default)">
            {tracking.events.map((event, index) => (
              <li
                key={index}
                className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-3"
              >
                <span className="font-medium">{STATUS_LABEL[event.status]}</span>
                <time className="text-sm text-(--text-secondary)" dateTime={event.occurred_at}>
                  {formatTime(event.occurred_at)}
                </time>
              </li>
            ))}
          </ol>
        ) : (
          <p className="text-sm text-(--text-secondary)">Chưa có mốc vận chuyển.</p>
        )}
        {tracking.events_truncated && (
          <p className="text-sm text-(--text-secondary)">Đang hiển thị các mốc gần nhất.</p>
        )}
      </section>
      <p className="text-sm text-(--text-secondary)">
        Liên kết hết hạn lúc{' '}
        <time dateTime={tracking.link_expires_at}>{formatTime(tracking.link_expires_at)}</time>.
      </p>
    </>
  );
}

export function RecipientTrackingPage({ token }: { token: string | null }) {
  const [state, setState] = useState<State>({ kind: token ? 'loading' : 'unavailable' });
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
          if (!controller.signal.aborted) setState(result);
        });
    });
    return () => controller.abort();
  }, [token, attempt]);

  return (
    <main className="mx-auto grid max-w-2xl gap-5 px-4 py-8 sm:px-6 sm:py-14">
      <header>
        <p className="mb-2 text-sm font-semibold text-(--text-secondary)">Ship Dễ</p>
        <h1 className="text-3xl font-semibold tracking-tight">Theo dõi vận đơn</h1>
      </header>
      {state.kind === 'ready' ? (
        <>
          <Overview tracking={state.tracking} />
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
        <p className="modern-card p-5" role="status">
          Đang tải hành trình…
        </p>
      ) : (
        <section className="modern-card p-5">
          <div role="status">
            <h2 className="text-lg font-semibold">{message[state.kind][0]}</h2>
            <p className="mt-2 text-sm text-(--text-secondary)">{message[state.kind][1]}</p>
          </div>
          {(state.kind === 'error' || state.kind === 'limited') && (
            <button
              type="button"
              className="btn-primary mt-4"
              onClick={() => {
                setState({ kind: 'loading' });
                setAttempt((value) => value + 1);
              }}
            >
              Thử lại
            </button>
          )}
        </section>
      )}
    </main>
  );
}

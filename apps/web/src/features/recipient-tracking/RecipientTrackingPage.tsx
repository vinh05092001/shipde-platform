'use client';

import type { RecipientTracking, RecipientTrackingResponse } from '@shipde/contracts';
import { motion, useReducedMotion } from 'framer-motion';
import { History, Link2Off, Package, RefreshCw, Truck } from 'lucide-react';
import { useEffect, useState } from 'react';
import { EmptyState } from '@/components/ui/EmptyState';
import { PageHeader } from '@/components/ui/PageHeader';
import { SectionCard } from '@/components/ui/SectionCard';
import { StatCard } from '@/components/ui/StatCard';
import { StatusBadge, type StatusTone } from '@/components/ui/StatusBadge';
import { CARRIER_LABEL, FRESHNESS_BADGE, STATUS_LABEL, formatTime } from '../tracking/labels';
import { DeliverySkeleton } from '../tracking/DeliveryTimeline';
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

const FRESHNESS_TONE: Record<RecipientTracking['freshness'], StatusTone> = {
  FRESH: 'ok',
  STALE: 'warn',
  FINAL: 'info',
  NO_EVENTS: 'warn',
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
  return (
    <>
      <SectionCard
        title={STATUS_LABEL[tracking.current_status]}
        icon={Package}
        actions={
          <button
            type="button"
            className="btn-secondary"
            aria-label="Cập nhật đơn"
            title="Cập nhật đơn"
            disabled={busy}
            onClick={refresh}
          >
            <RefreshCw aria-hidden="true" size={16} />
          </button>
        }
      >
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <StatusBadge
            tone={FRESHNESS_TONE[tracking.freshness]}
            label={FRESHNESS_BADGE[tracking.freshness].label}
          />
          {tracking.current_status_at && (
            <time
              className="text-sm tabular-nums text-(--text-secondary)"
              dateTime={tracking.current_status_at}
            >
              {formatTime(tracking.current_status_at)}
            </time>
          )}
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-(--border-subtle) pt-3 text-sm">
          <strong>{CARRIER_LABEL[tracking.carrier_code]}</strong>
          <span className="font-mono" aria-label="Mã vận đơn">
            {tracking.tracking_code_masked || '—'}
          </span>
        </div>
      </SectionCard>
      <StatCard
        label="Mốc vận chuyển hiển thị"
        value={tracking.events.length}
        tone={tracking.events.length ? 'info' : 'neutral'}
        icon={History}
        hint={tracking.events_truncated ? 'Chỉ hiện các mốc gần nhất.' : undefined}
      />
      <RecipientTimeline events={tracking.events} />
      <p className="text-sm text-(--text-secondary)">
        Liên kết hết hạn lúc{' '}
        <time className="tabular-nums" dateTime={tracking.link_expires_at}>
          {formatTime(tracking.link_expires_at)}
        </time>
        .
      </p>
    </>
  );
}

function RecipientTimeline({ events }: { events: RecipientTracking['events'] }) {
  const reduced = useReducedMotion();
  return (
    <SectionCard title="Hành trình" icon={History}>
      {events.length ? (
        <ol aria-label="Hành trình" data-testid="tracking-events">
          {events.map((event, index) => (
            <motion.li
              key={index}
              aria-current={index === 0 ? 'step' : undefined}
              data-testid={'tracking-event-' + index}
              initial={reduced || index === 0 ? false : { y: 4 }}
              animate={{ y: 0 }}
              transition={{ duration: reduced ? 0 : 0.2, ease: 'easeOut' }}
              className="relative flex items-start gap-4 pb-5 last:pb-0 before:absolute before:top-4 before:bottom-0 before:left-2 before:border-l before:border-(--border-strong) last:before:hidden"
            >
              <span
                aria-hidden="true"
                className={
                  'z-1 mt-1 size-4 shrink-0 rounded-full border-4 ' +
                  (index === 0
                    ? 'border-(--primary-subtle) bg-(--primary)'
                    : 'border-(--bg-card) bg-(--text-muted)')
                }
              />
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                  <strong>{STATUS_LABEL[event.status]}</strong>
                  {index === 0 && <StatusBadge tone="info" label="Mới nhất" />}
                </div>
                <time
                  dateTime={event.occurred_at}
                  className="text-sm tabular-nums text-(--text-secondary)"
                >
                  {formatTime(event.occurred_at)}
                </time>
              </div>
            </motion.li>
          ))}
        </ol>
      ) : (
        <EmptyState
          kind="first-use"
          variant="plain"
          title="Chưa có mốc vận chuyển."
          testId="tracking-empty"
        />
      )}
    </SectionCard>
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
    <main className="console-page console-stack mx-auto max-w-2xl">
      <PageHeader title="Theo dõi đơn" icon={Truck} />
      {state.kind === 'ready' ? (
        <>
          {state.refreshError && (
            <SectionCard ariaLabel="Lỗi cập nhật đơn">
              <EmptyState
                variant="plain"
                kind="error"
                title="Chưa thể cập nhật đơn"
                description={state.refreshError}
              />
            </SectionCard>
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
        <SectionCard ariaLabel="Trạng thái liên kết theo dõi">
          <EmptyState
            variant="plain"
            kind={
              state.kind === 'forbidden'
                ? 'forbidden'
                : state.kind === 'unavailable'
                  ? 'first-use'
                  : 'error'
            }
            icon={state.kind === 'unavailable' ? Link2Off : undefined}
            title={message[state.kind][0]}
            description={message[state.kind][1]}
            action={
              (state.kind === 'error' || state.kind === 'limited') && (
                <button type="button" className="btn-secondary" onClick={retry}>
                  <RefreshCw aria-hidden="true" size={16} />
                  Thử lại
                </button>
              )
            }
          />
        </SectionCard>
      )}
    </main>
  );
}

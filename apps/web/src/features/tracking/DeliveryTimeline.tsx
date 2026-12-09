'use client';

import type { ReactNode } from 'react';
import { motion, useReducedMotion } from 'framer-motion';
import { formatTime, STATUS_LABEL } from './labels';

type Milestone = {
  id: string;
  status: keyof typeof STATUS_LABEL;
  occurred_at: string;
};

export function DeliveryTimeline({
  events,
  empty,
  children,
}: {
  events: Milestone[];
  empty: string;
  children?: ReactNode;
}) {
  const reduced = useReducedMotion();
  return (
    <section className="modern-card p-5 sm:p-6" aria-labelledby="delivery-history">
      <h2 id="delivery-history" className="mb-4 text-lg font-semibold">
        Hành trình
      </h2>
      {events.length ? (
        <ol aria-labelledby="delivery-history" data-testid="tracking-events">
          {events.map((event, index) => (
            <motion.li
              key={event.id}
              aria-current={index === 0 ? 'step' : undefined}
              data-testid={`tracking-event-${event.id}`}
              initial={reduced || index === 0 ? false : { y: 4 }}
              animate={{ y: 0 }}
              transition={{ duration: reduced ? 0 : 0.2, ease: 'easeOut' }}
              className="relative flex items-start gap-4 pb-5 last:pb-0 before:absolute before:top-4 before:bottom-0 before:left-2 before:border-l before:border-(--border-strong) last:before:hidden"
            >
              <span
                aria-hidden="true"
                className={`z-1 mt-1 size-4 shrink-0 rounded-full border-4 ${index === 0 ? 'border-(--primary-subtle) bg-(--primary)' : 'border-(--bg-card) bg-(--text-muted)'}`}
              />
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                  <strong className="text-base">{STATUS_LABEL[event.status]}</strong>
                  {index === 0 && (
                    <span className="rounded bg-(--primary-subtle) px-2 text-xs font-semibold text-(--primary-hover)">
                      Mới nhất
                    </span>
                  )}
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
        <p data-testid="tracking-empty" className="text-sm text-(--text-secondary)">
          {empty}
        </p>
      )}
      {children}
    </section>
  );
}

export function DeliverySkeleton() {
  return (
    <div role="status" className="space-y-4">
      <span className="sr-only">Đang tải hành trình vận đơn</span>
      {[32, 48].map((height) => (
        <div key={height} aria-hidden="true" className="modern-card space-y-3 p-6">
          <div className="h-4 w-28 rounded bg-(--bg-subtle) motion-safe:animate-pulse" />
          <div
            className="w-2/3 rounded bg-(--bg-subtle) motion-safe:animate-pulse"
            style={{ height }}
          />
        </div>
      ))}
    </div>
  );
}

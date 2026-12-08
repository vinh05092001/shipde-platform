'use client';

import React from 'react';
import Link from 'next/link';
import { motion, useReducedMotion } from 'framer-motion';
import { EASE_OUT, MOTION, useCountUp } from './motion';

export type StatTone = 'neutral' | 'ok' | 'warn' | 'risk';

const TONE: Record<StatTone, { border: string; dot: string; text: string }> = {
  neutral: { border: 'border-(--border-subtle)', dot: '', text: 'text-(--text-secondary)' },
  ok: {
    border: 'border-(--status-ok-border)',
    dot: 'bg-(--status-ok-text)',
    text: 'font-medium text-(--status-ok-text)',
  },
  warn: {
    border: 'border-(--status-warn-text)',
    dot: 'bg-(--status-warn-text)',
    text: 'font-medium text-(--status-warn-text)',
  },
  risk: {
    border: 'border-(--status-risk-text)',
    dot: 'bg-(--status-risk-text)',
    text: 'font-medium text-(--status-risk-text)',
  },
};

const formatCount = (value: number) => String(value).replace(/\B(?=(\d{3})+(?!\d))/g, '.');

export interface StatTileProps {
  label: string;
  value: number;
  /** Destination list; the whole tile is the link. */
  href?: string;
  tone?: StatTone;
  /** One short line under the number (comparison or companion figure). */
  footnote?: string;
  footnoteTone?: StatTone;
  /** Position in its row, used to stagger the entrance. */
  index?: number;
  testId?: string;
  valueTestId?: string;
}

/** KPI tile: label, big counted-up number, optional footnote; lifts on hover when it links. */
export function StatTile({
  label,
  value,
  href,
  tone = 'neutral',
  footnote,
  footnoteTone = 'neutral',
  index = 0,
  testId,
  valueTestId,
}: StatTileProps) {
  const reduce = useReducedMotion();
  const shown = useCountUp(value);
  const name = `${label}: ${formatCount(value)}${footnote ? `. ${footnote}` : ''}`;
  const toneClass = TONE[tone];
  const body = (
    <>
      <span className="flex items-center justify-between gap-2 text-meta font-medium text-(--text-secondary)">
        {label}
        {toneClass.dot && (
          <span aria-hidden="true" className={`h-2 w-2 shrink-0 rounded-full ${toneClass.dot}`} />
        )}
      </span>
      {/* Assistive tech reads the final figure; the counting one is visual only. */}
      <span className="sr-only"> {formatCount(value)}. </span>
      <span
        aria-hidden="true"
        className="mt-2 block text-kpi leading-none font-bold tabular-nums text-(--text-primary)"
        data-testid={valueTestId}
      >
        {formatCount(shown)}
      </span>
      {footnote && (
        <span className={`mt-2 block text-meta ${TONE[footnoteTone].text}`}>{footnote}</span>
      )}
    </>
  );
  const shell = `block h-full rounded-xl border bg-(--bg-card) p-4 ${toneClass.border}`;
  return (
    <motion.div
      initial={reduce ? false : { opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: MOTION.base, ease: EASE_OUT, delay: index * 0.04 }}
      className="min-w-0"
    >
      {href ? (
        <Link
          href={href}
          data-testid={testId}
          className={`${shell} transition duration-(--motion-fast) ease-(--ease-out) hover:-translate-y-0.5 hover:shadow-md focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--border-focus) motion-reduce:hover:translate-y-0`}
        >
          {body}
        </Link>
      ) : (
        <div role="group" aria-label={name} data-testid={testId} className={shell}>
          {body}
        </div>
      )}
    </motion.div>
  );
}

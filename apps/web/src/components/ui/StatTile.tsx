'use client';

import React from 'react';
import Link from 'next/link';
import type { LucideIcon } from 'lucide-react';
import { motion, useReducedMotion } from 'framer-motion';
import { EASE_OUT, MOTION, useCountUp } from './motion';

export type StatTone = 'neutral' | 'ok' | 'warn' | 'risk' | 'info' | 'brand';

// The tile border stays neutral; the tone shows as the left stripe (`.kpi-tile[data-tone]`).
const TONE: Record<StatTone, { dot: string; text: string }> = {
  neutral: { dot: '', text: 'text-(--text-secondary)' },
  ok: {
    dot: 'bg-(--status-ok-text)',
    text: 'font-medium text-(--status-ok-text)',
  },
  warn: {
    dot: 'bg-(--status-warn-text)',
    text: 'font-medium text-(--status-warn-text)',
  },
  risk: {
    dot: 'bg-(--status-risk-text)',
    text: 'font-medium text-(--status-risk-text)',
  },
  info: {
    dot: 'bg-(--status-info-text)',
    text: 'font-medium text-(--status-info-text)',
  },
  brand: {
    dot: 'bg-(--primary)',
    text: 'font-medium text-(--surface-brand-text)',
  },
};

const formatCount = (value: number) => String(value).replace(/\B(?=(\d{3})+(?!\d))/g, '.');

/** A soft break after a thousands separator keeps each group of digits together. */
function wrapThousands(text: string) {
  return text.split(/(?<=\d\.)(?=\d)/).map((part, index) => (
    <React.Fragment key={index}>
      {index > 0 && <wbr />}
      {part}
    </React.Fragment>
  ));
}

export interface StatTileProps {
  label: string;
  value: number;
  /** Destination list; the whole tile is the link. */
  href?: string;
  tone?: StatTone;
  /** One short line under the number (comparison or companion figure). */
  footnote?: string;
  footnoteTone?: StatTone;
  /** Tone-coloured icon chip in place of the tone dot. */
  icon?: LucideIcon;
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
  icon: Icon,
  index = 0,
  testId,
  valueTestId,
}: StatTileProps) {
  const reduce = useReducedMotion();
  const shown = useCountUp(value);
  const formatted = formatCount(value);
  const name = `${label}: ${formatted}${footnote ? `. ${footnote}` : ''}`;
  const groupedValue = formatted.includes('.') ? ' console-kpi-grouped' : '';
  const toneClass = TONE[tone];
  const body = (
    <>
      {Icon ? (
        // Icon chip leads the label, so the label still ends right before the figure.
        <span className="flex items-center gap-2 console-label text-(--text-secondary)">
          <span aria-hidden="true" className="stat-card-chip" data-tone={tone}>
            <Icon size={16} />
          </span>
          {label}
        </span>
      ) : (
        <span className="flex items-center justify-between gap-2 console-label text-(--text-secondary)">
          {label}
          {toneClass.dot && (
            <span aria-hidden="true" className={`h-2 w-2 shrink-0 rounded-full ${toneClass.dot}`} />
          )}
        </span>
      )}
      {/* Assistive tech reads the final figure; the counting one is visual only. */}
      <span className="sr-only"> {formatted}. </span>
      <span
        aria-hidden="true"
        className={`mt-2 block console-kpi leading-none text-(--text-primary)${groupedValue}`}
        data-testid={valueTestId}
      >
        {wrapThousands(formatCount(shown))}
      </span>
      {footnote && (
        <span
          className={`clamp-2 mt-2 block text-meta ${TONE[footnoteTone].text}`}
          title={footnote}
        >
          {wrapThousands(footnote)}
        </span>
      )}
    </>
  );
  const shell =
    'kpi-tile @container block h-full rounded-xl border border-(--border-card) bg-(--bg-card) shadow-(--shadow-card) console-card-pad';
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
          data-tone={tone}
          className={`${shell} focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--border-focus)`}
        >
          {body}
        </Link>
      ) : (
        <div role="group" aria-label={name} data-testid={testId} data-tone={tone} className={shell}>
          {body}
        </div>
      )}
    </motion.div>
  );
}

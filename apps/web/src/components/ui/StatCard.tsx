import React from 'react';
import Link from 'next/link';
import type { LucideIcon } from 'lucide-react';

export type StatCardTone = 'neutral' | 'ok' | 'warn' | 'risk' | 'info' | 'brand';

export interface StatCardProps {
  label: string;
  /** Pre-formatted figure (count, VND amount, percentage). */
  value: React.ReactNode;
  /** Plain-text value for the accessible name when `value` is markup. */
  valueText?: string;
  /** One short line under the figure (comparison, companion number). */
  hint?: React.ReactNode;
  tone?: StatCardTone;
  icon?: LucideIcon;
  /** The card is a link to this list. */
  href?: string;
  /** The card is a toggle, e.g. a quick filter; `pressed` shows whether it is applied. */
  onClick?: () => void;
  pressed?: boolean;
  testId?: string;
  valueTestId?: string;
}

/**
 * KPI card: label (with a tone-coloured icon chip), a large tabular figure and an optional hint.
 * Tone adds a 3px accent and icon colour from the status tokens; the label always names the figure,
 * so colour never carries meaning alone.
 */
export function StatCard({
  label,
  value,
  valueText,
  hint,
  tone = 'neutral',
  icon: Icon,
  href,
  onClick,
  pressed,
  testId,
  valueTestId,
}: StatCardProps) {
  const body = (
    <>
      <span className="flex items-center justify-between gap-2">
        <span className="console-label text-(--text-secondary)">{label}</span>
        {Icon && (
          <span aria-hidden="true" className="stat-card-chip" data-tone={tone}>
            <Icon size={16} />
          </span>
        )}
      </span>{' '}
      <span className="console-kpi leading-none text-(--text-primary)" data-testid={valueTestId}>
        {value}
      </span>
      {hint && (
        <span
          className="clamp-2 text-meta text-(--text-secondary)"
          title={typeof hint === 'string' ? hint : undefined}
        >
          {hint}
        </span>
      )}
    </>
  );
  if (href)
    return (
      <Link href={href} className="stat-card" data-tone={tone} data-testid={testId}>
        {body}
      </Link>
    );
  if (onClick)
    return (
      <button
        type="button"
        className="stat-card"
        data-tone={tone}
        data-testid={testId}
        aria-pressed={pressed ?? false}
        onClick={onClick}
      >
        {body}
      </button>
    );
  return (
    <div
      role="group"
      aria-label={valueText !== undefined ? `${label}: ${valueText}` : undefined}
      className="stat-card"
      data-tone={tone}
      data-testid={testId}
    >
      {body}
    </div>
  );
}

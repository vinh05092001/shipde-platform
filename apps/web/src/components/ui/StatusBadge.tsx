import React from 'react';
import type { LucideIcon } from 'lucide-react';

/** Status tones map one-to-one onto the DESIGN.md status tokens (plus the brand highlight). */
export type StatusTone = 'ok' | 'warn' | 'risk' | 'info' | 'brand' | 'neutral';

const TONE_CLASS: Record<StatusTone, string> = {
  ok: 'badge-ok',
  warn: 'badge-warn',
  risk: 'badge-risk',
  info: 'badge-info',
  brand: 'badge-brand',
  neutral: 'badge-info',
};

export interface StatusBadgeProps {
  tone: StatusTone;
  /** Visible Vietnamese label; colour never carries the status alone. */
  label: string;
  /** Icon instead of the default dot. */
  icon?: LucideIcon;
  /** Explains the status on hover and to assistive tech. */
  title?: string;
  className?: string;
  testId?: string;
  /** Raw status code for tests and styling hooks. */
  status?: string;
}

/** Tone-based status pill: a dot (or icon) plus the label, coloured by the status tokens. */
export function StatusBadge({
  tone,
  label,
  icon: Icon,
  title,
  className = '',
  testId,
  status,
}: StatusBadgeProps) {
  return (
    <span
      className={`${TONE_CLASS[tone]} whitespace-nowrap ${className}`.trim()}
      title={title}
      data-tone={tone}
      data-status={status}
      data-testid={testId}
    >
      {Icon ? (
        <Icon aria-hidden="true" size={12} className="shrink-0" />
      ) : (
        <span aria-hidden="true" className="status-dot" />
      )}
      {label}
    </span>
  );
}

/** Shipment lifecycle → tone: delivered ok, moving info/brand, returning warn, lost/damaged risk. */
const SHIPMENT_TONE: Record<string, StatusTone> = {
  DRAFT: 'neutral',
  PICKING: 'info',
  IN_TRANSIT: 'info',
  OUT_FOR_DELIVERY: 'brand',
  DELIVERED: 'ok',
  RETURNING: 'warn',
  RETURNED: 'neutral',
  CANCELLED: 'neutral',
  LOST: 'risk',
  DAMAGED: 'risk',
};

export function shipmentStatusTone(status: string): StatusTone {
  return SHIPMENT_TONE[status] ?? 'neutral';
}

/** Staff account status → tone. */
const USER_TONE: Record<string, StatusTone> = {
  ACTIVE: 'ok',
  SUSPENDED: 'warn',
  DISABLED: 'risk',
  PENDING_VERIFICATION: 'neutral',
  INVITED: 'brand',
};

export function userStatusTone(status: string): StatusTone {
  return USER_TONE[status] ?? 'neutral';
}

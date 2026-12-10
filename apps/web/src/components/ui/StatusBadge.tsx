import React from 'react';
import {
  CircleAlert,
  CircleCheck,
  CircleDashed,
  Clock,
  Info,
  Truck,
  type LucideIcon,
} from 'lucide-react';

import { Badge } from '@/components/ui/badge';

/** Status tones map one-to-one onto the DESIGN.md status tokens (plus the brand highlight). */
export type StatusTone = 'ok' | 'warn' | 'risk' | 'info' | 'brand' | 'neutral';

/** Default leading icon per tone, used when `icon="auto"`. */
export const TONE_ICON: Record<StatusTone, LucideIcon> = {
  ok: CircleCheck,
  warn: Clock,
  risk: CircleAlert,
  info: Info,
  brand: Truck,
  neutral: CircleDashed,
};

export interface StatusBadgeProps {
  tone: StatusTone;
  /** Visible Vietnamese label; colour never carries the status alone. */
  label: string;
  /** Leading lucide icon instead of the default dot; `"auto"` picks the tone's icon. */
  icon?: LucideIcon | 'auto';
  /** Explains the status on hover and to assistive tech. */
  title?: string;
  className?: string;
  testId?: string;
  /** Raw status code for tests and styling hooks. */
  status?: string;
}

/** Tone-based status pill on the shared Badge primitive: a dot (or icon) plus the label. */
export function StatusBadge({
  tone,
  label,
  icon,
  title,
  className,
  testId,
  status,
}: StatusBadgeProps) {
  const Icon = icon === 'auto' ? TONE_ICON[tone] : icon;
  return (
    <Badge
      tone={tone}
      className={className}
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
    </Badge>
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

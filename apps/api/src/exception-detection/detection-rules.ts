import type { ExceptionTypeEnum, ShipmentStatusEnum } from '@prisma/client';

const HOUR_MS = 3600 * 1000;

/**
 * D2: the time-based A1 rules. A case opens once the shipment has stayed in `status` for
 * `detectAfterHours` since the carrier's own `occurred_at`; staff then have `rescueHours` more.
 * The rescue windows are the legacy CN-08 SLA hours (PICKUP_DELAY 6, STUCK_IN_TRANSIT 48).
 */
export const DETECTION_RULES: Readonly<
  Partial<
    Record<
      ShipmentStatusEnum,
      { type: ExceptionTypeEnum; detectAfterHours: number; rescueHours: number }
    >
  >
> = Object.freeze({
  PICKING: { type: 'PICKUP_DELAY', detectAfterHours: 24, rescueHours: 6 },
  IN_TRANSIT: { type: 'STUCK_IN_TRANSIT', detectAfterHours: 48, rescueHours: 48 },
});

export type BasisEvent = {
  normalized_status: ShipmentStatusEnum;
  raw_status: string;
  occurred_at: Date;
};

export type Detection = { type: ExceptionTypeEnum; deadline_at: Date };

/**
 * D2/D3: decides from the event that occurred last (FEAT-TRK-04 order) and the database clock.
 * Without an event there is no carrier time, so nothing is detected (never measured from receipt,
 * from the shipment record or from when detection ran). The deadline depends only on `occurred_at`,
 * so every run, early or late, computes the same deadline for the same event.
 */
export function detect(
  latest: BasisEvent | undefined,
  now: Date,
  failedDelivery = false
): Detection | null {
  if (!latest || latest.occurred_at > now) return null;
  if (failedDelivery) {
    // Existing CN-08 rescue window: 12 hours from the failed attempt, not from receipt.
    return {
      type: 'DELIVERY_FAIL',
      deadline_at: new Date(latest.occurred_at.getTime() + 12 * HOUR_MS),
    };
  }
  const rule = Object.hasOwn(DETECTION_RULES, latest.normalized_status)
    ? DETECTION_RULES[latest.normalized_status]
    : undefined;
  if (!rule) return null;
  const since = latest.occurred_at.getTime();
  if (now.getTime() - since < rule.detectAfterHours * HOUR_MS) return null;
  return {
    type: rule.type,
    deadline_at: new Date(since + (rule.detectAfterHours + rule.rescueHours) * HOUR_MS),
  };
}

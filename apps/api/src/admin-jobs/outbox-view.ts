import type { OutboxEventSummary } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';

/** D3: states an operator can act on. PUBLISHED rows are history, not queue work. */
export const INSPECTABLE_STATUSES = ['PENDING', 'PROCESSING', 'FAILED'] as const;
export type InspectableStatus = (typeof INSPECTABLE_STATUSES)[number];

export type OutboxQuery = { status: InspectableStatus; page: number; page_size: number };

export type OutboxRow = {
  id: string;
  event_type: string;
  status: InspectableStatus;
  attempts: number;
  version: bigint;
  last_error: string | null;
  correlation_id: string;
  created_at: Date;
  scheduled_at: Date;
};

const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const EVENT_TYPE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const DIGITS = /^[1-9][0-9]{0,5}$/;

function positive(value: unknown, fallback: number, max: number): number | null {
  if (value === undefined) return fallback;
  if (typeof value !== 'string' || !DIGITS.test(value)) return null;
  const n = Number(value);
  return n <= max ? n : null;
}

function inspectable(value: unknown): InspectableStatus | null {
  if (value === undefined) return 'FAILED';
  if (typeof value !== 'string') return null;
  return INSPECTABLE_STATUSES.find((s) => s === value) ?? null;
}

/**
 * D5: query values are type-checked before any pattern; every invalid field is named at once and
 * no submitted value is echoed.
 */
export function outboxQuery(raw: { status?: unknown; page?: unknown; page_size?: unknown }) {
  const status = inspectable(raw.status);
  const page = positive(raw.page, 1, 100000);
  const page_size = positive(raw.page_size, 50, 200);
  const bad = [
    ...(status === null ? ['status'] : []),
    ...(page === null ? ['page'] : []),
    ...(page_size === null ? ['page_size'] : []),
  ];
  if (status === null || page === null || page_size === null) {
    const fields = bad.map((field) => ({
      field,
      code: 'INVALID_VALUE',
      message: 'Kiểm tra trường này',
    }));
    throw new CanonicalApiException(
      400,
      'VALIDATION_ERROR',
      'Tham số truy vấn hàng đợi không hợp lệ',
      false,
      undefined,
      fields
    );
  }
  return { status, page, page_size } satisfies OutboxQuery;
}

/**
 * D8: the row version the database trigger bumps on every update. A value outside 0..2^53-1 is a
 * data fault, so the request fails closed (the module filter answers 503) instead of rounding.
 */
export function outboxVersion(value: bigint): number {
  if (value < 0n || value > BigInt(Number.MAX_SAFE_INTEGER))
    throw new Error('outbox version outside the safe integer range');
  return Number(value);
}

/**
 * D4: a closed projection. Payload and last_error are never read into the response: they can carry
 * recipient or provider text. A stored correlation ID is shown only in UUID form, because a client
 * may have supplied a phone number as its correlation ID.
 */
export function outboxView(row: OutboxRow): OutboxEventSummary {
  return {
    id: row.id,
    event_type: EVENT_TYPE.test(row.event_type) ? row.event_type : null,
    status: row.status,
    // D8: the stored count of the current dispatch round; a requeue starts a new round at 0.
    attempts: row.attempts,
    version: outboxVersion(row.version),
    has_error: typeof row.last_error === 'string' && row.last_error.length > 0,
    correlation_id: UUID.test(row.correlation_id) ? row.correlation_id.toLowerCase() : null,
    created_at: row.created_at.toISOString(),
    scheduled_at: row.scheduled_at.toISOString(),
  };
}

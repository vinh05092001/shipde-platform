import { CanonicalApiException } from '../auth/auth.service';
import { isUuid } from '../settlement-periods/period-input';

/** The two independent dimensions of a settlement batch (STATE-MACHINES "Settlement batch"). */
export const CARRIER_TRANSFER_STATUSES = ['NOT_REPORTED', 'REPORTED'] as const;
export const BANK_STATUSES = [
  'NO_DATA',
  'UNMATCHED',
  'MATCHED_FULL',
  'RECEIVED_SHORT',
  'RECEIVED_OVER',
] as const;
export type CarrierTransferStatus = (typeof CARRIER_TRANSFER_STATUSES)[number];
export type BankStatus = (typeof BANK_STATUSES)[number];

/** Same batch reference shape the carrier statement import accepts (FEAT-IMP-04). */
const BATCH_REF = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,63}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

// Field names only: submitted values never enter an error body.
function invalid(field: string, code = 'INVALID_VALUE'): never {
  throw new CanonicalApiException(
    400,
    'VALIDATION_ERROR',
    'Lô đối soát không hợp lệ',
    false,
    undefined,
    [{ field, code, message: 'Kiểm tra trường này' }]
  );
}

const notFound = () =>
  new CanonicalApiException(404, 'NOT_FOUND', 'Không tìm thấy lô đối soát', false);

/** A malformed path id is the same 404 as an unknown one (checked after the 403 shop check). */
export function pathId(value: unknown): string {
  if (!isUuid(value)) throw notFound();
  return value.toLowerCase();
}

function closed(body: unknown, fields: readonly string[]): Record<string, unknown> {
  if (!body || typeof body !== 'object' || Array.isArray(body)) invalid('body');
  const b = body as Record<string, unknown>;
  const unknownKey = Object.keys(b).find((key) => !fields.includes(key));
  if (unknownKey !== undefined) invalid(unknownKey, 'UNKNOWN_FIELD');
  return b;
}

/** Integer VND in 0..MAX_SAFE_INTEGER; fractions are 400 (the body reader already rejects `1e3`). */
function vnd(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) invalid(field);
  return value;
}

/** FEAT-BAT-01 D11: the most waybills one carrier batch may state (mirrored by the CHECK). */
export const MAX_BATCH_WAYBILLS = 1_000_000;

/** D11: optional; absent is "not stated" (null), never guessed as 0. */
function waybillCount(value: unknown): number | null {
  if (value === undefined) return null;
  const ok = typeof value === 'number' && Number.isSafeInteger(value);
  if (!ok || value < 0 || value > MAX_BATCH_WAYBILLS) invalid('carrier_reported_waybill_count');
  return value;
}

/** Strict create body: the batch reference, its control amount and the stated waybill count. */
export function batchInput(body: unknown) {
  const b = closed(body, [
    'external_batch_ref',
    'carrier_reported_amount_vnd',
    'carrier_reported_waybill_count',
  ]);
  if (typeof b.external_batch_ref !== 'string' || !BATCH_REF.test(b.external_batch_ref))
    invalid('external_batch_ref');
  return {
    external_batch_ref: b.external_batch_ref,
    carrier_reported_amount_vnd: vnd(b.carrier_reported_amount_vnd, 'carrier_reported_amount_vnd'),
    carrier_reported_waybill_count: waybillCount(b.carrier_reported_waybill_count),
  };
}

/** Carrier dimension only: the calendar day the carrier reported the transfer. */
export function carrierTransferInput(body: unknown) {
  const b = closed(body, ['reported_on']);
  const raw = b.reported_on;
  const d = typeof raw === 'string' && DATE.test(raw) ? new Date(`${raw}T00:00:00Z`) : null;
  if (!d || Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== raw)
    invalid('reported_on');
  return { reported_on: d };
}

/** Historical route/amount names retained; this command records an unverified observation. */
export function bankMatchInput(body: unknown) {
  const b = closed(body, ['received_amount_vnd', 'reason', 'expected_version']);
  const received_amount_vnd = vnd(b.received_amount_vnd, 'received_amount_vnd');
  const expected_version = vnd(b.expected_version, 'expected_version');
  if (expected_version > 2_147_483_647) invalid('expected_version');
  const reason = typeof b.reason === 'string' ? b.reason.trim() : '';
  if (
    !reason ||
    Array.from(reason).length > 500 ||
    Array.from(reason).some((c) => {
      const n = c.charCodeAt(0);
      return n < 32 || n === 127;
    })
  )
    invalid('reason');
  return { received_amount_vnd, reason, expected_version };
}

export type BankMatchInput = ReturnType<typeof bankMatchInput>;

/**
 * D3: the bank status depends only on the bank amount and the batch control amount, never on the
 * carrier transfer status. No bank observation is NO_DATA; observed but nothing received is
 * UNMATCHED; otherwise the received total is compared with the carrier-reported amount.
 */
export function bankStatusFor(reported: number, received: number | null): BankStatus {
  if (received === null) return 'NO_DATA';
  if (received === 0) return 'UNMATCHED';
  if (received === reported) return 'MATCHED_FULL';
  return received < reported ? 'RECEIVED_SHORT' : 'RECEIVED_OVER';
}

/** Thrown when a stored amount cannot leave as an exact integer VND number (fails closed, 500). */
export class BatchAmountRangeError extends CanonicalApiException {
  constructor() {
    super(500, 'INTERNAL_ERROR', 'Số tiền của lô vượt phạm vi cho phép', false);
  }
}

/** BigInt from the database to an exact JSON number in 0..MAX_SAFE_INTEGER, else fail closed. */
export function toVnd(amount: bigint): number {
  if (amount < 0n || amount > BigInt(Number.MAX_SAFE_INTEGER)) throw new BatchAmountRangeError();
  return Number(amount);
}

export function listInput(query: Record<string, unknown>) {
  const positive = (raw: unknown, fallback: number, max: number, field: string) => {
    if (raw === undefined) return fallback;
    const n = typeof raw === 'string' && /^[1-9][0-9]{0,5}$/.test(raw) ? Number(raw) : 0;
    if (n < 1 || n > max) invalid(field);
    return n;
  };
  return {
    page: positive(query.page, 1, 100000, 'page'),
    page_size: positive(query.page_size, 50, 200, 'page_size'),
  };
}

export type BatchInput = ReturnType<typeof batchInput>;
export type BatchListInput = ReturnType<typeof listInput>;

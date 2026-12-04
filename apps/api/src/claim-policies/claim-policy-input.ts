import type { CarrierCodeEnum } from '@prisma/client';
import { CanonicalApiException } from '../auth/auth.service';
import { localDate } from '../claim-deadlines/claim-deadline';

export const CARRIERS: readonly CarrierCodeEnum[] = ['GHN', 'GHTK', 'VIETTEL_POST', 'JT'];
export const CATEGORIES = ['LOST', 'DAMAGED', 'FEE', 'COD'] as const;
export const TRIGGERS = [
  'PICKED_UP',
  'DELIVERED',
  'RETURN_RECEIVED',
  'STATEMENT_RECEIVED',
] as const;
export const EVIDENCE = [
  'PACKING_PHOTO',
  'PACKING_VIDEO',
  'INVOICE',
  'DELIVERY_PROOF',
  'RETURN_RECEIPT_PHOTO',
  'CARRIER_STATEMENT',
  'CORRESPONDENCE',
] as const;

const FIELDS = [
  'carrier_code',
  'claim_category',
  'trigger_event',
  'deadline_days',
  'evidence_requirements',
  'source_reference',
  'effective_from',
  'effective_to',
];
const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

// Field names only: submitted values never enter an error body.
function invalid(field: string, code = 'INVALID_VALUE'): never {
  throw new CanonicalApiException(
    400,
    'VALIDATION_ERROR',
    'Chính sách khiếu nại không hợp lệ',
    false,
    undefined,
    [{ field, code, message: 'Kiểm tra trường này' }]
  );
}

function oneOf<T extends string>(value: unknown, allowed: readonly T[], field: string): T {
  if (typeof value !== 'string' || !(allowed as readonly string[]).includes(value)) invalid(field);
  return value as T;
}

/** Calendar date at UTC midnight; rejects impossible dates such as 2026-02-30. */
function date(value: unknown, field: string): Date {
  const d = typeof value === 'string' && DATE.test(value) ? new Date(`${value}T00:00:00Z`) : null;
  if (!d || Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== value) invalid(field);
  return d;
}

function evidence(value: unknown) {
  if (!Array.isArray(value) || value.length === 0 || value.length > EVIDENCE.length)
    invalid('evidence_requirements');
  const codes = value.map((v) => oneOf(v, EVIDENCE, 'evidence_requirements'));
  if (new Set(codes).size !== codes.length) invalid('evidence_requirements', 'DUPLICATE');
  return codes;
}

/** Strict create body: closed key set, closed vocabularies and a required source (BR-CLM-01). */
export function policyInput(body: unknown) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) invalid('body');
  const b = body as Record<string, unknown>;
  const unknownKey = Object.keys(b).find((key) => !FIELDS.includes(key));
  // `!== undefined`: an empty property name ("") is falsy but still an unknown key.
  if (unknownKey !== undefined) invalid(unknownKey, 'UNKNOWN_FIELD');
  const days = b.deadline_days;
  if (typeof days !== 'number' || !Number.isInteger(days) || days < 1 || days > 365)
    invalid('deadline_days');
  const source = typeof b.source_reference === 'string' ? b.source_reference.trim() : '';
  // Code points, as OpenAPI maxLength and PostgreSQL VARCHAR(512) count them (not UTF-16 units).
  if (!source || [...source].length > 512 || /\p{Cc}/u.test(source)) invalid('source_reference');
  const from = date(b.effective_from, 'effective_from');
  const to = b.effective_to == null ? null : date(b.effective_to, 'effective_to');
  if (to && to < from) invalid('effective_to', 'BEFORE_EFFECTIVE_FROM');
  return {
    carrier_code: oneOf(b.carrier_code, CARRIERS, 'carrier_code'),
    claim_category: oneOf(b.claim_category, CATEGORIES, 'claim_category'),
    trigger_event: oneOf(b.trigger_event, TRIGGERS, 'trigger_event'),
    deadline_days: days,
    evidence_requirements: evidence(b.evidence_requirements),
    source_reference: source,
    effective_from: from,
    effective_to: to,
  };
}

function positive(raw: unknown, fallback: number, max: number, field: string) {
  if (raw === undefined) return fallback;
  const n = typeof raw === 'string' && /^[1-9][0-9]{0,5}$/.test(raw) ? Number(raw) : 0;
  if (n < 1 || n > max) invalid(field);
  return n;
}

/** Optional filters plus the shared page/page_size convention (default 50, max 200). */
export function listInput(query: Record<string, unknown>) {
  return {
    carrier_code:
      query.carrier_code === undefined
        ? undefined
        : oneOf(query.carrier_code, CARRIERS, 'carrier_code'),
    claim_category:
      query.claim_category === undefined
        ? undefined
        : oneOf(query.claim_category, CATEGORIES, 'claim_category'),
    page: positive(query.page, 1, 100000, 'page'),
    page_size: positive(query.page_size, 50, 200, 'page_size'),
  };
}

const EFFECTIVE_KEYS = ['carrier_code', 'claim_category', 'on'];

/**
 * D24: exactly carrier, category and an optional local day (default: today in Asia/Ho_Chi_Minh).
 * A repeated key arrives as an array and is refused like any other non-string value.
 */
export function effectiveInput(query: Record<string, unknown>, now = new Date()) {
  const unknownKey = Object.keys(query).find((key) => !EFFECTIVE_KEYS.includes(key));
  if (unknownKey !== undefined) invalid(unknownKey, 'UNKNOWN_FIELD');
  const on = query.on === undefined ? localDate(now) : query.on;
  date(on, 'on');
  return {
    carrier_code: oneOf(query.carrier_code, CARRIERS, 'carrier_code'),
    claim_category: oneOf(query.claim_category, CATEGORIES, 'claim_category'),
    on: on as string,
  };
}

export function isUuid(value: string): boolean {
  return UUID.test(value);
}

/**
 * The correlation id an audit row may keep: a UUID (the form the server generates), else `null`,
 * so a client-chosen X-Correlation-Id such as a phone number never reaches `new_value` or `reason`.
 */
export function auditCorrelationId(correlationId: string): string | null {
  return isUuid(correlationId) ? correlationId : null;
}

export type PolicyInput = ReturnType<typeof policyInput>;
export type ListInput = ReturnType<typeof listInput>;
export type EffectiveInput = ReturnType<typeof effectiveInput>;

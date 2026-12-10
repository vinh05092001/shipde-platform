import { CarrierCodeEnum, ExceptionCaseStatusEnum, ExceptionTypeEnum } from '@prisma/client';
import { CanonicalApiException } from '../auth/auth.service';

const TYPES = Object.values(ExceptionTypeEnum);
const STATUSES = Object.values(ExceptionCaseStatusEnum);
/** D3: cases in these states are finished and leave the default workbox. */
export const CLOSED: readonly ExceptionCaseStatusEnum[] = ['RESCUED', 'RETURNED', 'UNRESOLVED'];

/**
 * D20: the workbox tabs. NEEDS_ACTION is the D3 default (every state but CLOSED); ALL is every state.
 * Groups other than these two list their states exactly.
 */
export const STATUS_GROUPS = {
  NEEDS_ACTION: null,
  WAITING_REATTEMPT: ['REATTEMPT_REQUESTED', 'WAITING_REATTEMPT'],
  RESCUED: ['RESCUED'],
  RETURNS: ['RETURNING', 'RETURNED'],
  ALL: STATUSES,
} as const satisfies Record<string, readonly ExceptionCaseStatusEnum[] | null>;
export type StatusGroup = keyof typeof STATUS_GROUPS;
const GROUPS = Object.keys(STATUS_GROUPS) as StatusGroup[];
/** D21: a waybill search is 3..64 characters of a stored code, matched literally (no wildcards). */
const LIKE_SPECIAL = /[%_\\]/;
const WAYBILL_PART = /^[A-Z0-9.-]{3,64}$/;

const CARRIERS = Object.values(CarrierCodeEnum);
const DUE_STATES = ['OVERDUE', 'DUE_SOON', 'ON_TRACK'] as const;
/** D12: the A2 filters, each optional and present on the query only when sent. */
const RANGES = {
  min_age_hours: 87600,
  max_age_hours: 87600,
  cod_min: Number.MAX_SAFE_INTEGER,
  cod_max: Number.MAX_SAFE_INTEGER,
  min_attempts: 1000,
  max_attempts: 1000,
} as const;
type RangeKey = keyof typeof RANGES;
const PAIRS: [RangeKey, RangeKey][] = [
  ['min_age_hours', 'max_age_hours'],
  ['cod_min', 'cod_max'],
  ['min_attempts', 'max_attempts'],
];
const FIELDS = [
  'page',
  'page_size',
  'type',
  'status',
  'status_group',
  'q',
  'carrier_code',
  'warehouse_id',
  'assigned_to',
  'due_state',
  ...Object.keys(RANGES),
];
const UUID = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/;

export type DueStateFilter = (typeof DUE_STATES)[number];
export type WorkboxFilters = Partial<Record<RangeKey, number>> & {
  carrier_code?: CarrierCodeEnum;
  /** A lowercase UUID naming a warehouse row (D12). */
  warehouse_id?: string;
  /** A lowercase user id, or `UNASSIGNED`. */
  assigned_to?: string;
  due_state?: DueStateFilter;
  /** D21: part of a waybill code in the stored form (NFC, no whitespace, upper case). */
  q?: string;
};
/** D22: what the summary counts over; the list adds paging and the state choice. */
export type SummaryQuery = WorkboxFilters & { type?: ExceptionTypeEnum };
export type WorkboxQuery = SummaryQuery & {
  page: number;
  page_size: number;
  status?: ExceptionCaseStatusEnum;
  status_group?: StatusGroup;
};

// Field names only: submitted values never enter an error body.
function invalid(field: string): never {
  throw new CanonicalApiException(
    400,
    'VALIDATION_ERROR',
    'Bộ lọc hộp việc ngoại lệ không hợp lệ',
    false,
    undefined,
    [{ field, code: 'INVALID_VALUE', message: 'Kiểm tra trường này' }]
  );
}

function bounded(raw: unknown, fallback: number, max: number, field: string) {
  if (raw === undefined) return fallback;
  const n = typeof raw === 'string' && /^[1-9][0-9]{0,5}$/.test(raw) ? Number(raw) : 0;
  if (n < 1 || n > max) invalid(field);
  return n;
}

function oneOf<T extends string>(raw: unknown, allowed: readonly T[], field: string) {
  if (raw === undefined) return undefined;
  if (typeof raw !== 'string' || !allowed.includes(raw as T)) invalid(field);
  return raw as T;
}

/** A whole number from 0 to `max`, without sign, exponent or leading zeros. */
function count(raw: unknown, max: number, field: string) {
  if (typeof raw !== 'string' || !/^(?:0|[1-9][0-9]{0,15})$/.test(raw)) invalid(field);
  const n = Number(raw);
  if (n > max) invalid(field);
  return n;
}

function reference(raw: unknown, field: string, extra?: string) {
  if (typeof raw !== 'string') invalid(field);
  if (raw === extra) return raw;
  const id = raw.toLowerCase();
  // A warehouse reference must already be lowercase: an uppercase one would be a code (D4).
  if (!UUID.test(id) || (field === 'warehouse_id' && id !== raw)) invalid(field);
  return id;
}

/** D21: normalised like a typed waybill (tracking lookup D8); anything else is refused. */
function waybillPart(raw: unknown) {
  if (typeof raw !== 'string') invalid('q');
  const code = raw.normalize('NFC').replace(/\s+/gu, '').toUpperCase();
  if (LIKE_SPECIAL.test(code) || !WAYBILL_PART.test(code)) invalid('q');
  return code;
}

/** D12: the A2 filters; a min above its max names the max field. */
function filters(query: Record<string, unknown>): WorkboxFilters {
  const out: WorkboxFilters = {};
  if (query.carrier_code !== undefined)
    out.carrier_code = oneOf(query.carrier_code, CARRIERS, 'carrier_code');
  if (query.warehouse_id !== undefined)
    out.warehouse_id = reference(query.warehouse_id, 'warehouse_id');
  if (query.assigned_to !== undefined)
    out.assigned_to = reference(query.assigned_to, 'assigned_to', 'UNASSIGNED');
  if (query.due_state !== undefined)
    out.due_state = oneOf(query.due_state, DUE_STATES, 'due_state');
  if (query.q !== undefined) out.q = waybillPart(query.q);
  for (const key of Object.keys(RANGES) as RangeKey[])
    if (query[key] !== undefined) out[key] = count(query[key], RANGES[key], key);
  for (const [min, max] of PAIRS) {
    const low = out[min];
    const high = out[max];
    if (low !== undefined && high !== undefined && low > high) invalid(max);
  }
  return out;
}

/**
 * Strict query: known keys only, each at most once; page <= 100000, page_size 1..200 (default 50);
 * the D12 filters are added only when sent.
 */
export function workboxQuery(query: Record<string, unknown>): WorkboxQuery {
  const unknown = Object.keys(query).find((key) => !FIELDS.includes(key));
  if (unknown !== undefined) invalid('query');
  return {
    page: bounded(query.page, 1, 100000, 'page'),
    page_size: bounded(query.page_size, 50, 200, 'page_size'),
    type: oneOf(query.type, TYPES, 'type'),
    status: oneOf(query.status, STATUSES, 'status'),
    ...stateChoice(query),
    ...filters(query),
  };
}

/** D20: a tab group replaces the single state; sending both is ambiguous and refused. */
function stateChoice(query: Record<string, unknown>): Pick<WorkboxQuery, 'status_group'> {
  if (query.status_group === undefined) return {};
  if (query.status !== undefined) invalid('status_group');
  return { status_group: oneOf(query.status_group, GROUPS, 'status_group') };
}

/** D22: the summary takes the list filters but no paging and no state choice (it counts each). */
export function summaryQuery(query: Record<string, unknown>): SummaryQuery {
  const listOnly = ['page', 'page_size', 'status', 'status_group'];
  const unknown = Object.keys(query).find((key) => !FIELDS.includes(key) || listOnly.includes(key));
  if (unknown !== undefined) invalid('query');
  const type = oneOf(query.type, TYPES, 'type');
  return { ...(type ? { type } : {}), ...filters(query) };
}

/** D27: the assignee list takes no parameters. */
export function noQuery(query: Record<string, unknown>): void {
  if (Object.keys(query).length > 0) invalid('query');
}

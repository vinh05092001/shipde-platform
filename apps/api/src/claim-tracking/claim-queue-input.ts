import { ClaimStatusEnum } from '@prisma/client';
import { CanonicalApiException } from '../auth/auth.service';
import { CARRIERS, CATEGORIES } from '../claim-policies/claim-policy-input';
import { isUuid } from '../orders/order-input';
import { dayStart } from '../orders/order-list-input';

const FILTERS = ['q', 'carrier', 'type', 'assignee_id', 'created_from', 'created_to'];
const LIST_KEYS = ['status', 'page', 'page_size', 'sort'];
const SORTS = ['updated_at:desc', 'created_at:desc', 'carrier_deadline:asc'] as const;

function invalid(): never {
  throw new CanonicalApiException(
    400,
    'VALIDATION_ERROR',
    'Bộ lọc hàng đợi khiếu nại không hợp lệ'
  );
}

function choice<T extends string>(value: string | undefined, choices: readonly T[]) {
  if (value === undefined) return undefined;
  return choices.find((item) => item === value) ?? invalid();
}

function positive(value: string | undefined, fallback: number, max: number) {
  if (value === undefined) return fallback;
  if (!/^[1-9]\d*$/.test(value) || Number(value) > max) invalid();
  return Number(value);
}

export function queueQuery(raw: Record<string, unknown>, mode: 'list' | 'summary') {
  const values: Record<string, string | undefined> = Object.create(null);
  for (const [key, value] of Object.entries(raw)) {
    if (!FILTERS.includes(key) && !(mode === 'list' && LIST_KEYS.includes(key))) invalid();
    if (typeof value !== 'string' || !value.trim() || value.includes('\0')) invalid();
    values[key] = value;
  }
  const q = values.q?.trim();
  if (q && [...q].length > 128) invalid();
  if (values.assignee_id && !isUuid(values.assignee_id)) invalid();
  const { created_from, created_to } = values;
  if (created_from && dayStart(created_from) === null) invalid();
  if (created_to && dayStart(created_to) === null) invalid();
  if (created_from && created_to && created_from > created_to) invalid();
  return {
    q,
    created_from,
    created_to,
    assignee_id: values.assignee_id,
    carrier: choice(values.carrier, CARRIERS),
    type: choice(values.type, CATEGORIES),
    status: choice(values.status, Object.values(ClaimStatusEnum)),
    sort: choice(values.sort, SORTS) ?? 'updated_at:desc',
    page: positive(values.page, 1, 100000),
    page_size: positive(values.page_size, 25, 100),
  };
}

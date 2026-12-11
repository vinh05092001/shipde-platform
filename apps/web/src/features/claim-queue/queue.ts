import type { ClaimQueueItem, ClaimQueueList, ClaimQueueSummary } from '@shipde/contracts';
import type { StatusTone } from '@/components/ui/StatusBadge';
import { isObject, isUuid } from '../claim-policies/claim-policies-api';
import { CARRIER_LABEL } from '../claim-policies/labels';
import { isTimestamp } from '../exceptions/timestamp';

export const statuses = {
  DRAFT: { label: 'Nháp', tone: 'neutral' },
  SUBMITTED: { label: 'Đã gửi', tone: 'info' },
  IN_REVIEW: { label: 'Đang xem xét', tone: 'warn' },
  ACCEPTED: { label: 'Đã chấp nhận', tone: 'ok' },
  REJECTED: { label: 'Đã từ chối', tone: 'risk' },
  CLOSED: { label: 'Đã đóng', tone: 'neutral' },
} satisfies Record<ClaimQueueItem['status'], { label: string; tone: StatusTone }>;

export const sortOptions = {
  'created_at:desc': 'Mới tạo',
  'carrier_deadline:asc': 'Hạn gần nhất',
};
const sortDescriptions: Record<string, string> = {
  'created_at:desc': 'Hồ sơ tạo gần nhất hiển thị trước.',
  'carrier_deadline:asc': 'Hồ sơ có hạn khiếu nại gần nhất hiển thị trước.',
};
export function sortDescription(sort: string) {
  return sortDescriptions[sort] ?? 'Hồ sơ cập nhật gần nhất hiển thị trước.';
}

export const emptyFilters = {
  q: '',
  carrier: '',
  type: '',
  assignee_id: '',
  created_from: '',
  created_to: '',
  status: '',
  sort: '',
};

export function queuePaths(filters: typeof emptyFilters, page: number) {
  const { status, sort, ...shared } = filters;
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(shared)) {
    if (value.trim()) params.set(key, value.trim());
  }
  const base = '/api/v1/claims';
  const summary = base + '/summary' + (params.size ? '?' + params : '');
  if (status) params.set('status', status);
  if (sort) params.set('sort', sort);
  params.set('page', String(page));
  return { list: base + '?' + params, summary };
}

const count = (v: unknown): v is number =>
  typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
const nullableText = (v: unknown) => v === null || typeof v === 'string';

function item(v: unknown): v is ClaimQueueItem {
  return (
    isObject(v) &&
    isUuid(v.id) &&
    typeof v.status === 'string' &&
    Object.hasOwn(statuses, v.status) &&
    typeof v.carrier_code === 'string' &&
    Object.hasOwn(CARRIER_LABEL, v.carrier_code) &&
    typeof v.claim_type === 'string' &&
    typeof v.tracking_code === 'string' &&
    nullableText(v.carrier_ticket) &&
    nullableText(v.assignee_display_name) &&
    count(v.requested_amount) &&
    count(v.accepted_amount) &&
    count(v.evidence_count) &&
    isTimestamp(v.created_at) &&
    isTimestamp(v.updated_at) &&
    (v.deadline_at === null || isTimestamp(v.deadline_at))
  );
}

function dataOf(body: unknown) {
  return isObject(body) &&
    isObject(body.meta) &&
    typeof body.meta.correlation_id === 'string' &&
    isObject(body.data)
    ? body.data
    : null;
}

export function decodeList(body: unknown): ClaimQueueList | null {
  const data = dataOf(body);
  if (!data) return null;
  const { items, page, page_size, total } = data;
  return count(total) &&
    count(page) &&
    page >= 1 &&
    page <= 100000 &&
    count(page_size) &&
    page_size >= 1 &&
    page_size <= 100 &&
    Array.isArray(items) &&
    items.length === Math.min(page_size, Math.max(0, total - (page - 1) * page_size)) &&
    items.every(item)
    ? { items, page, page_size, total }
    : null;
}

function counts(v: unknown): v is ClaimQueueSummary['by_status'] {
  return (
    isObject(v) &&
    Object.keys(v).length === Object.keys(statuses).length &&
    Object.keys(statuses).every((s) => count(v[s]))
  );
}

export function decodeSummary(body: unknown): ClaimQueueSummary | null {
  const data = dataOf(body);
  if (!data || !count(data.total) || !counts(data.by_status)) return null;
  const { total, by_status } = data;
  return Object.values(by_status).reduce((sum, n) => sum + n, 0) === total
    ? { total, by_status }
    : null;
}

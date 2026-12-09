import type { Prisma } from '@prisma/client';
import type { SupportAccessRequestEvent, SupportAccessRequestPage } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { isUuid } from './support-access.input';
import {
  SAFE_ROUTE_TEMPLATE,
  SUPPORT_REQUEST_ACTION,
  SUPPORT_REQUEST_METHODS,
  SUPPORT_REQUEST_OUTCOMES,
} from './support-grant.guard';

/** D11: a short, fixed page. The newest requests come first. */
export const REQUEST_PAGE_SIZE = 20;
export const MAX_REQUEST_PAGE = 500;

function invalid(field: string): never {
  throw new CanonicalApiException(
    400,
    'VALIDATION_ERROR',
    'Tham số danh sách yêu cầu hỗ trợ không hợp lệ',
    false,
    undefined,
    [{ field, code: 'INVALID_VALUE', message: 'Kiểm tra trường này' }]
  );
}

/** Only `page` (a whole number 1..500); any other key, a repeat or an array is 400. */
export function requestPageQuery(raw: Record<string, unknown>): number {
  const keys = Object.keys(raw);
  if (keys.some((k) => k !== 'page')) invalid('query');
  if (raw.page === undefined) return 1;
  if (typeof raw.page !== 'string' || !/^[1-9]\d{0,2}$/.test(raw.page)) invalid('page');
  const page = Number(raw.page);
  if (page > MAX_REQUEST_PAGE) invalid('page');
  return page;
}

type Row = {
  id: string;
  actor: string | null;
  entity_id: string;
  new_value: Prisma.JsonValue;
  created_at: Date;
};

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * Rebuilds each event from closed values only, so a row written by anything else under the same
 * action shows nothing it should not: a field that is not one of the known values reads as null.
 */
export function toRequestEvent(row: Row): SupportAccessRequestEvent {
  const v = isObject(row.new_value) ? row.new_value : {};
  const pick = <T extends string>(value: unknown, allowed: readonly T[]): T | null =>
    typeof value === 'string' && (allowed as readonly string[]).includes(value)
      ? (value as T)
      : null;
  const grant = isUuid(v.support_grant_id) ? v.support_grant_id.toLowerCase() : null;
  return {
    id: row.id,
    support_grant_id: grant ?? (isUuid(row.entity_id) ? row.entity_id.toLowerCase() : null),
    method: pick(v.method, SUPPORT_REQUEST_METHODS),
    route_template:
      typeof v.route_template === 'string' && SAFE_ROUTE_TEMPLATE.test(v.route_template)
        ? v.route_template
        : null,
    scope: pick(v.scope, ['READ_ONLY', 'READ_WRITE'] as const),
    outcome: pick(v.outcome, SUPPORT_REQUEST_OUTCOMES),
    actor_id: isUuid(row.actor) ? row.actor.toLowerCase() : null,
    occurred_at: row.created_at.toISOString(),
  };
}

/** The shop's own requests only: the shop comes from the session, never from the request. */
export async function readRequestPage(
  db: Pick<Prisma.TransactionClient, 'auditLog'>,
  merchantId: string,
  page: number
): Promise<SupportAccessRequestPage> {
  const rows = await db.auditLog.findMany({
    where: { merchant_id: merchantId, action: SUPPORT_REQUEST_ACTION },
    orderBy: [{ created_at: 'desc' }, { id: 'desc' }],
    skip: (page - 1) * REQUEST_PAGE_SIZE,
    take: REQUEST_PAGE_SIZE + 1,
    select: { id: true, actor: true, entity_id: true, new_value: true, created_at: true },
  });
  return {
    items: rows.slice(0, REQUEST_PAGE_SIZE).map(toRequestEvent),
    page,
    page_size: REQUEST_PAGE_SIZE,
    has_more: rows.length > REQUEST_PAGE_SIZE,
  };
}

import {
  call,
  isRecord,
  parseSummary,
  SupportRequestError,
  type SupportSummary,
} from './support-api';
import { isUuid } from './support-command';
import type { SupportReplyCommand } from './support-reply';

export const LIST_PAGE = 20;
export const THREAD_PAGE = 100;

export interface SupportListFilter {
  status: SupportSummary['status'] | '';
  context_type: SupportSummary['context_type'] | '';
  offset: number;
}

export interface SupportReply {
  id: string;
  author_role: 'SHOP' | 'SHIPDE_OPERATOR';
  message: string;
  created_at: string;
}

const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

/** One bad item fails the whole read, so no ticket or reply is silently hidden. */
function every<T>(data: unknown, parse: (item: unknown) => T | null): T[] | null {
  if (!Array.isArray(data)) return null;
  const parsed = data.map(parse);
  return parsed.every((item) => item !== null) ? (parsed as T[]) : null;
}

/** GET /api/v1/support/requests: asks for one extra row to know whether a next page exists. */
export async function fetchSupportList(
  token: string,
  filter: SupportListFilter,
  signal: AbortSignal,
  requestId: string
): Promise<{ rows: SupportSummary[]; more: boolean }> {
  const query = new URLSearchParams({
    limit: String(LIST_PAGE + 1),
    offset: String(filter.offset),
  });
  if (filter.status) query.set('status', filter.status);
  if (filter.context_type) query.set('context_type', filter.context_type);
  const { body, correlationId } = await call(
    `/support/requests?${query}`,
    { signal, headers: auth(token) },
    requestId
  );
  const rows = every(isRecord(body) ? body.data : null, parseSummary);
  if (!rows) throw new SupportRequestError('unavailable', correlationId);
  return { rows: rows.slice(0, LIST_PAGE), more: rows.length > LIST_PAGE };
}

export function parseReply(data: unknown, ticketId: string): SupportReply | null {
  if (!isRecord(data) || !isUuid(data.id) || !isUuid(data.request_id)) return null;
  if (data.request_id.toLowerCase() !== ticketId.toLowerCase()) return null;
  const { author_role, message, created_at } = data;
  if (author_role !== 'SHOP' && author_role !== 'SHIPDE_OPERATOR') return null;
  if (typeof message !== 'string') return null;
  if (typeof created_at !== 'string' || Number.isNaN(Date.parse(created_at))) return null;
  return { id: data.id, author_role, message, created_at };
}

/** GET /api/v1/support/requests/{id}/replies, oldest first. */
export async function fetchReplies(
  token: string,
  ticketId: string,
  offset: number,
  signal: AbortSignal,
  requestId: string
): Promise<SupportReply[]> {
  const { body, correlationId } = await call(
    `/support/requests/${encodeURIComponent(ticketId)}/replies?limit=${THREAD_PAGE}&offset=${offset}`,
    { signal, headers: auth(token) },
    requestId
  );
  const replies = every(isRecord(body) ? body.data : null, (item) => parseReply(item, ticketId));
  if (!replies) throw new SupportRequestError('unavailable', correlationId);
  return replies;
}

/** POST /api/v1/support/requests/{id}/replies with the command's fixed message and key. */
export async function postReply(
  token: string,
  ticketId: string,
  command: SupportReplyCommand,
  signal: AbortSignal
): Promise<SupportReply> {
  const { status, body, correlationId } = await call(
    `/support/requests/${encodeURIComponent(ticketId)}/replies`,
    {
      method: 'POST',
      signal,
      headers: {
        ...auth(token),
        'Content-Type': 'application/json',
        'Idempotency-Key': command.idempotencyKey,
      },
      body: JSON.stringify({ message: command.message }),
    },
    command.requestId
  );
  const reply = status === 201 && isRecord(body) ? parseReply(body.data, ticketId) : null;
  if (!reply) throw new SupportRequestError('unavailable', correlationId);
  return reply;
}

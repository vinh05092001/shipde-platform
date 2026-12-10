import { sessionFetch as fetch } from '@/lib/session-transport';
import { isUuid, type SupportCreateCommand } from './support-command';

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';

export type SupportFailure =
  | 'unauthenticated'
  | 'forbidden'
  | 'not_found'
  /** 400: nothing was created or read. */
  | 'rejected'
  /** 409 IDEMPOTENCY_CONFLICT: the key was used with other text; nothing new was created. */
  | 'conflict'
  /** No usable answer. For a create, the ticket may or may not exist. */
  | 'unavailable';

/** Carries only a kind and a lookup code. Server text is never shown. */
export class SupportRequestError extends Error {
  constructor(
    readonly kind: SupportFailure,
    readonly correlationId: string,
    /** The canonical error code, only used to tell 409 kinds apart; never shown. */
    readonly code: string | null = null
  ) {
    super(kind);
    this.name = 'SupportRequestError';
  }
}

export const SUPPORT_STATUSES = ['OPEN', 'IN_PROGRESS', 'WAITING_FOR_SHOP', 'RESOLVED'] as const;
export const SUPPORT_CONTEXTS = [
  'NONE',
  'ORDER',
  'SHIPMENT',
  'STATEMENT',
  'CLAIM',
  'DISCREPANCY',
] as const;

export interface SupportSummary {
  id: string;
  subject: string;
  status: (typeof SUPPORT_STATUSES)[number];
  version?: number;
  resolved_at?: string | null;
  context_type: (typeof SUPPORT_CONTEXTS)[number];
  context_id: string | null;
  created_at: string;
}

export interface SupportTicket extends SupportSummary {
  description: string;
}

/** Decided from the status alone, before the body is read, so a broken body cannot unlock. */
const KIND_BY_STATUS: Record<number, SupportFailure> = {
  400: 'rejected',
  401: 'unauthenticated',
  403: 'forbidden',
  404: 'not_found',
  409: 'conflict',
};

type Json = Record<string, unknown>;
export const isRecord = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const SAFE_ID = /^[A-Za-z0-9._:-]{1,128}$/;
const CODE = /^[A-Z][A-Z_]{0,63}$/;

function codeOf(body: unknown): string | null {
  const code = isRecord(body) && isRecord(body.error) ? body.error.code : null;
  return typeof code === 'string' && CODE.test(code) ? code : null;
}

function correlationOf(body: unknown, response: Response, fallback: string): string {
  const fromMeta = isRecord(body) && isRecord(body.meta) ? body.meta.correlation_id : null;
  if (typeof fromMeta === 'string' && SAFE_ID.test(fromMeta)) return fromMeta;
  const fromHeader = response.headers.get('x-correlation-id');
  if (fromHeader && SAFE_ID.test(fromHeader)) return fromHeader;
  return fallback;
}

/** One call: a lost connection is `unavailable`; an abort is rethrown for the caller to drop. */
export async function call(url: string, init: RequestInit, fallback: string) {
  let response: Response;
  try {
    response = await fetch(`${API_BASE}/api/v1${url}`, { ...init, cache: 'no-store' });
  } catch (error) {
    if (init.signal?.aborted) throw error;
    throw new SupportRequestError('unavailable', fallback);
  }
  const failure = response.ok ? null : (KIND_BY_STATUS[response.status] ?? 'unavailable');
  const body: unknown = await response.json().catch(() => null);
  if (init.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
  const correlationId = correlationOf(body, response, fallback);
  if (failure) throw new SupportRequestError(failure, correlationId, codeOf(body));
  return { status: response.status, body, correlationId };
}

/** POST /api/v1/support/requests with the command's fixed text and Idempotency-Key. */
export async function postSupportRequest(
  token: string,
  command: SupportCreateCommand,
  signal: AbortSignal
): Promise<{ id: string; correlationId: string }> {
  const { status, body, correlationId } = await call(
    '/support/requests',
    {
      method: 'POST',
      signal,
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        'Idempotency-Key': command.idempotencyKey,
      },
      body: JSON.stringify({
        subject: command.subject,
        description: command.description,
        ...(command.draft && {
          draft_version: command.draft.version,
          draft_writer: command.draft.writer,
          draft_create_id: command.draft.createId,
        }),
      }),
    },
    command.requestId
  );
  const data = isRecord(body) ? body.data : null;
  if (status !== 201 || !isRecord(data) || !isUuid(data.id)) {
    throw new SupportRequestError('unavailable', correlationId);
  }
  return { id: data.id, correlationId };
}

/** A list row or ticket header; anything unexpected is null so the read fails instead. */
export function parseSummary(data: unknown): SupportSummary | null {
  if (!isRecord(data) || !isUuid(data.id)) return null;
  const { subject, status, context_type, context_id, created_at } = data;
  if (typeof subject !== 'string') return null;
  if (!SUPPORT_STATUSES.some((s) => s === status)) return null;
  if (!SUPPORT_CONTEXTS.some((c) => c === context_type)) return null;
  if (context_id !== null && typeof context_id !== 'string') return null;
  if (typeof created_at !== 'string' || Number.isNaN(Date.parse(created_at))) return null;
  const version =
    typeof data.version === 'number' && Number.isSafeInteger(data.version) && data.version >= 1
      ? data.version
      : undefined;
  const resolvedAt =
    data.resolved_at === null ||
    (typeof data.resolved_at === 'string' && !Number.isNaN(Date.parse(data.resolved_at)))
      ? data.resolved_at
      : undefined;
  return {
    id: data.id,
    subject,
    status: status as SupportSummary['status'],
    ...(version !== undefined ? { version } : {}),
    ...(resolvedAt !== undefined ? { resolved_at: resolvedAt } : {}),
    context_type: context_type as SupportSummary['context_type'],
    context_id,
    created_at,
  };
}

function parseTicket(data: unknown, id: string): SupportTicket | null {
  const summary = parseSummary(data);
  if (!summary || summary.id.toLowerCase() !== id.toLowerCase()) return null;
  const description = isRecord(data) ? data.description : null;
  return typeof description === 'string' ? { ...summary, description } : null;
}

/** GET /api/v1/support/requests/{id}; the answer must describe the ticket that was asked for. */
export async function fetchSupportRequest(
  token: string,
  id: string,
  signal: AbortSignal,
  requestId: string
): Promise<SupportTicket> {
  const { body, correlationId } = await call(
    `/support/requests/${encodeURIComponent(id)}`,
    { signal, headers: { Authorization: `Bearer ${token}` } },
    requestId
  );
  const ticket = parseTicket(isRecord(body) ? body.data : null, id);
  if (!ticket) throw new SupportRequestError('unavailable', correlationId);
  return ticket;
}

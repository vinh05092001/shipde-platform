import { sessionFetch as fetch } from '@/lib/session-transport';
import type { ReturnIssueCaseDetail } from '@shipde/contracts';
import { isTimestamp } from '@/features/tracking/timestamp';

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';

export const ISSUE_TYPES = ['MISSING_ITEM', 'WRONG_ITEM', 'DAMAGED'] as const;
export type IssueType = (typeof ISSUE_TYPES)[number];
const DISCREPANCY_STATUSES = 'OPEN CONFIRMED DISPUTED WAIVED CARRIED_FORWARD RESOLVED'.split(' ');
/** The 409 codes of openReturnIssueCase (D3, D4); any other 409 code is shown as unknown. */
export const CONFLICT_CODES = [
  'RETURN_NOT_RECEIVED',
  'WAYBILL_MISSING',
  'EVIDENCE_REQUIRED',
  'ISSUE_CASE_CONFLICT',
] as const;
export type ConflictCode = (typeof CONFLICT_CODES)[number];

export type IssueFailureKind =
  /** 401: the session that asked is no longer valid. */
  | 'session'
  /** The stored session changed while the request ran: the answer is not shown (D16). */
  | 'session_changed'
  /** 403: no permission or the return is outside the actor's scope. */
  | 'forbidden'
  /** 404: unknown, other-shop or malformed return id, one answer by design (D5). */
  | 'not_found'
  /** 409 on open: nothing was written. */
  | 'conflict'
  /** 400/413 on open: the request was refused, nothing was written. */
  | 'rejected'
  /** Network, 5xx, any other status or an answer outside the published contract. */
  | 'unavailable';

/** Carries only a kind, a known 409 code and a lookup code. Server text is never kept. */
export class IssueError extends Error {
  constructor(
    readonly kind: IssueFailureKind,
    readonly correlationId: string | null = null,
    readonly code: ConflictCode | null = null
  ) {
    super(kind);
    this.name = 'IssueError';
  }
}

export interface IssueCaseList {
  cases: ReturnIssueCaseDetail[];
  correlationId: string;
}

export interface IssueOpened {
  /** 201 opened a case and its discrepancy; 200 returned the stored case (D4). */
  created: boolean;
  caseId: string;
  correlationId: string;
}

export type Json = Record<string, unknown>;
const isRecord = (v: unknown): v is Json =>
  v !== null && typeof v === 'object' && !Array.isArray(v);
/** The schemas are closed (additionalProperties: false): exactly these keys. */
export const hasKeys = (v: unknown, keys: readonly string[]): v is Json =>
  isRecord(v) && Object.keys(v).length === keys.length && keys.every((k) => Object.hasOwn(v, k));
const oneOf = (list: readonly string[], v: unknown): v is string =>
  typeof v === 'string' && list.includes(v);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (v: unknown): v is string => typeof v === 'string' && UUID.test(v);
const sameUuid = (a: unknown, b: string) => isUuid(a) && a.toLowerCase() === b.toLowerCase();
const isWaybill = (v: unknown) => typeof v === 'string' && v.trim() !== '' && v.length <= 128;
const isCount = (v: unknown) => Number.isSafeInteger(v) && (v as number) >= 0;
const SAFE_ID = /^[A-Za-z0-9._:-]{1,128}$/;

const EVIDENCE_KEYS = ['id', 'mime_type', 'file_size', 'checksum_sha256', 'status', 'uploaded_at'];
const DISCREPANCY_KEYS = ['id', 'type', 'status', 'amount', 'resolved_at'];
const DETAIL_KEYS =
  'id return_id issue_type waybill opened_by opened_at discrepancy evidence'.split(' ');
const CASE_KEYS =
  'id return_id discrepancy_id issue_type waybill evidence_attachment_ids opened_by opened_at'.split(
    ' '
  );

const isEvidence = (v: unknown) =>
  hasKeys(v, EVIDENCE_KEYS) &&
  isUuid(v.id) &&
  typeof v.mime_type === 'string' &&
  isCount(v.file_size) &&
  typeof v.checksum_sha256 === 'string' &&
  typeof v.status === 'string' &&
  isTimestamp(v.uploaded_at);

const isDiscrepancy = (v: unknown) =>
  hasKeys(v, DISCREPANCY_KEYS) &&
  isUuid(v.id) &&
  typeof v.type === 'string' &&
  oneOf(DISCREPANCY_STATUSES, v.status) &&
  Number.isSafeInteger(v.amount) &&
  (v.resolved_at === null || isTimestamp(v.resolved_at));

/** One `ReturnIssueCaseDetail` of the requested return; anything else is off-contract. */
function isDetail(v: unknown, returnId: string): v is ReturnIssueCaseDetail {
  return (
    hasKeys(v, DETAIL_KEYS) &&
    isUuid(v.id) &&
    sameUuid(v.return_id, returnId) &&
    oneOf(ISSUE_TYPES, v.issue_type) &&
    isWaybill(v.waybill) &&
    isUuid(v.opened_by) &&
    isTimestamp(v.opened_at) &&
    isDiscrepancy(v.discrepancy) &&
    Array.isArray(v.evidence) &&
    v.evidence.every(isEvidence)
  );
}

export function metaOf(body: Json): string | null {
  const meta = body.meta;
  if (!hasKeys(meta, ['correlation_id']) || typeof meta.correlation_id !== 'string') return null;
  return meta.correlation_id === '' ? null : meta.correlation_id;
}

/** `ReturnIssueCaseListResponse` for `returnId`: at most three distinct cases (D8). */
export function decodeList(body: unknown, returnId: string): IssueCaseList | null {
  if (!hasKeys(body, ['success', 'data', 'meta']) || body.success !== true) return null;
  const correlationId = metaOf(body);
  const data = body.data;
  if (!correlationId || !Array.isArray(data) || data.length > 3) return null;
  if (!data.every((item) => isDetail(item, returnId))) return null;
  const ids = new Set(data.map((item) => (item as { id: string }).id.toLowerCase()));
  if (ids.size !== data.length) return null;
  return { cases: data as ReturnIssueCaseDetail[], correlationId };
}

/** 201 `ReturnIssueCaseResponse` or 200 `ReturnIssueCaseReplayResponse` for the sent command. */
export function decodeOpened(
  body: unknown,
  status: number,
  returnId: string,
  issueType: IssueType
): IssueOpened | null {
  if (!hasKeys(body, ['success', 'data', 'meta']) || body.success !== true) return null;
  const correlationId = metaOf(body);
  const d = body.data;
  if (!correlationId || !hasKeys(d, CASE_KEYS)) return null;
  const ids = d.evidence_attachment_ids;
  const valid =
    isUuid(d.id) &&
    sameUuid(d.return_id, returnId) &&
    isUuid(d.discrepancy_id) &&
    d.issue_type === issueType &&
    isWaybill(d.waybill) &&
    Array.isArray(ids) &&
    ids.every(isUuid) &&
    // A new case needs evidence (minItems: 1); a replay may show none in the actor's scope.
    (status === 200 || ids.length > 0) &&
    isUuid(d.opened_by) &&
    isTimestamp(d.opened_at);
  return valid ? { created: status === 201, caseId: d.id as string, correlationId } : null;
}

/** The kind follows the status alone; only a known 409 code is taken from the body. */
export function failureOf(status: number, body: unknown, correlationId: string | null): IssueError {
  if (status === 401) return new IssueError('session', correlationId);
  if (status === 403) return new IssueError('forbidden', correlationId);
  if (status === 404) return new IssueError('not_found', correlationId);
  if (status === 400 || status === 413) return new IssueError('rejected', correlationId);
  if (status === 409) {
    const error = isRecord(body) && isRecord(body.error) ? body.error : null;
    const code = CONFLICT_CODES.find((known) => known === error?.code) ?? null;
    return new IssueError('conflict', correlationId, code);
  }
  return new IssueError('unavailable', correlationId);
}

function correlationOf(body: unknown, response: Response): string | null {
  const fromBody = isRecord(body) ? metaOf(body) : null;
  const value = fromBody ?? response.headers.get('x-correlation-id');
  return value && SAFE_ID.test(value) ? value : null;
}

/**
 * One request. A status without a body this panel reads (anything but 200, 201 and 409) fails on
 * the status line alone, before the body, so a 401/403/404 holds even if the body never arrives.
 */
export async function call(
  token: string,
  path: string,
  signal: AbortSignal,
  init: RequestInit = {}
): Promise<{ status: number; body: unknown; correlationId: string | null }> {
  let response: Response;
  try {
    response = await fetch(`${API_BASE}/api/v1${path}`, {
      ...init,
      cache: 'no-store',
      signal,
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
        ...(init.body ? { 'Content-Type': 'application/json' } : {}),
      },
    });
  } catch (error) {
    if (signal.aborted) throw error;
    throw new IssueError('unavailable');
  }
  const { status } = response;
  if (status !== 200 && status !== 201 && status !== 409) {
    const header = response.headers.get('x-correlation-id');
    throw failureOf(status, null, header && SAFE_ID.test(header) ? header : null);
  }
  const body: unknown = await response.json().catch(() => null);
  if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
  return { status, body, correlationId: correlationOf(body, response) };
}

const casesPath = (returnId: string) => `/returns/${encodeURIComponent(returnId)}/issue-cases`;

/** GET /returns/{return_id}/issue-cases (listReturnIssueCases). */
export async function fetchIssueCases(
  token: string,
  returnId: string,
  signal: AbortSignal
): Promise<IssueCaseList> {
  const { status, body, correlationId } = await call(token, casesPath(returnId), signal);
  if (status !== 200) throw failureOf(status, body, correlationId);
  const list = decodeList(body, returnId);
  if (!list) throw new IssueError('unavailable', correlationId);
  return list;
}

/** POST /returns/{return_id}/issue-cases (openReturnIssueCase) with exactly `{ issue_type }`. */
export async function openIssueCase(
  token: string,
  returnId: string,
  issueType: IssueType,
  signal: AbortSignal
): Promise<IssueOpened> {
  const { status, body, correlationId } = await call(token, casesPath(returnId), signal, {
    method: 'POST',
    body: JSON.stringify({ issue_type: issueType }),
  });
  if (status !== 200 && status !== 201) throw failureOf(status, body, correlationId);
  const opened = decodeOpened(body, status, returnId, issueType);
  if (!opened) throw new IssueError('unavailable', correlationId);
  return opened;
}

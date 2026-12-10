import { sessionFetch as fetch } from '@/lib/session-transport';
import { isUuid, type SupportField } from './support-command';

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';
const DRAFT_URL = '/api/v1/drafts/support_request';

export type DraftFields = Record<SupportField, string>;

/** FormDraft (openapi.yaml) for `support_request`, decoded against the closed schema. */
export interface ServerDraft {
  readonly version: number;
  readonly fields: DraftFields;
  readonly savedAt: string;
}

/**
 * A read's 404 is "no draft", a discard's 204 (or 404) is "discarded"; a 409 carries the stored
 * version (null when no live draft exists; a discard's 409 always names the newer draft), or `tombstone`: the draft was discarded and only its
 * `discarded_version` starts a new one (D8). Every error body is decoded strictly first.
 */
export type DraftAnswer =
  | { kind: 'draft'; draft: ServerDraft }
  | { kind: 'none' }
  | { kind: 'discarded' }
  | { kind: 'conflict'; currentVersion: number | null }
  /** `createId`: the create whose transaction wrote the tombstone; null after a DELETE (D8). */
  | { kind: 'tombstone'; version: number; createId: string | null }
  | { kind: 'unauthenticated' }
  | { kind: 'forbidden' }
  | { kind: 'failed' };

type Json = Record<string, unknown>;
const isRecord = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

// Hours 00-23, minutes and seconds 00-59 (no leap second), offset Z or +/-hh:mm in range.
const DATE_TIME =
  /^(\d{4})-(\d{2})-(\d{2})T([01]\d|2[0-3]):[0-5]\d:[0-5]\d(\.\d+)?(Z|[+-]([01]\d|2[0-3]):[0-5]\d)$/i;

/** RFC 3339 with a real calendar date (Date.parse would turn 02-30 into 03-02). */
export function isDateTime(value: unknown): value is string {
  const m = typeof value === 'string' ? DATE_TIME.exec(value) : null;
  if (!m) return false;
  const [year, month, day] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
  );
}

const LIMITS: Record<string, number> = {
  subject: 200,
  description: 5000,
  context_type: 32,
  context_id: 64,
};
const DRAFT_KEYS = ['form_key', 'version', 'fields', 'saved_at', 'expires_at'];
const isVersion = (value: unknown): value is number =>
  Number.isSafeInteger(value) && (value as number) >= 1;

/** The whole `{ data, meta }` answer; anything off the contract is a failure, not a draft. */
export function decodeDraft(body: unknown): ServerDraft | null {
  if (!isRecord(body) || !isRecord(body.meta) || typeof body.meta.correlation_id !== 'string') {
    return null;
  }
  const data = body.data;
  if (!isRecord(data) || Object.keys(data).some((key) => !DRAFT_KEYS.includes(key))) return null;
  if (data.form_key !== 'support_request' || !isVersion(data.version)) return null;
  if (!isDateTime(data.saved_at) || !isDateTime(data.expires_at)) return null;
  const raw = data.fields;
  if (!isRecord(raw)) return null;
  for (const [name, value] of Object.entries(raw)) {
    const max = Object.hasOwn(LIMITS, name) ? LIMITS[name] : undefined;
    if (max === undefined || typeof value !== 'string' || Array.from(value).length > max) {
      return null;
    }
  }
  const text = (name: SupportField) => (typeof raw[name] === 'string' ? (raw[name] as string) : '');
  return {
    version: data.version,
    fields: { subject: text('subject'), description: text('description') },
    savedAt: data.saved_at,
  };
}

const optionalString = (value: unknown) => value === undefined || typeof value === 'string';
const fieldEntry = (value: unknown) =>
  isRecord(value) &&
  optionalString(value.field) &&
  optionalString(value.code) &&
  optionalString(value.message);

/** ErrorResponse (openapi.yaml): code, message, retryable and meta.correlation_id are required. */
export function decodeErrorBody(body: unknown): Json | null {
  if (!isRecord(body) || !isRecord(body.meta) || typeof body.meta.correlation_id !== 'string') {
    return null;
  }
  const error = body.error;
  if (!isRecord(error) || typeof error.code !== 'string' || typeof error.message !== 'string') {
    return null;
  }
  if (typeof error.retryable !== 'boolean' || !optionalString(error.next_action)) return null;
  const fields = error.fields;
  if (fields !== undefined && !(Array.isArray(fields) && fields.every(fieldEntry))) return null;
  return error;
}

/**
 * FormDraftConflict: a strict envelope with `current_version` (integer >= 1 or null). CONFLICT, or
 * DRAFT_DISCARDED with `current_version` null, an integer `discarded_version` and
 * `discarded_by_create` (a UUID or null; required, so an answer without it is a failure).
 */
function conflict(body: unknown): DraftAnswer {
  const error = decodeErrorBody(body);
  if (!error || !Object.hasOwn(error, 'current_version')) return { kind: 'failed' };
  const value = error.current_version;
  if (error.code === 'DRAFT_DISCARDED' && value === null && isVersion(error.discarded_version)) {
    const by = error.discarded_by_create;
    if (by !== null && !isUuid(by)) return { kind: 'failed' };
    return { kind: 'tombstone', version: error.discarded_version, createId: by };
  }
  const valid = error.code === 'CONFLICT' && (value === null || isVersion(value));
  return valid ? { kind: 'conflict', currentVersion: value } : { kind: 'failed' };
}

/**
 * One draft request. The status decides first (401/403 never wait for a body that may never
 * arrive); an abort is rethrown so the caller drops the answer.
 */
async function call(token: string, init: RequestInit, query = ''): Promise<DraftAnswer> {
  let response: Response;
  try {
    response = await fetch(`${API_BASE}${DRAFT_URL}${query}`, {
      ...init,
      cache: 'no-store',
      headers: { ...init.headers, Authorization: `Bearer ${token}` },
    });
  } catch (error) {
    if (init.signal?.aborted) throw error;
    return { kind: 'failed' };
  }
  if (response.status === 401) return { kind: 'unauthenticated' };
  if (response.status === 403) return { kind: 'forbidden' };
  const discard = init.method === 'DELETE';
  if (response.status === 204 && discard) return { kind: 'discarded' };
  const body: unknown = await response.json().catch(() => undefined);
  if (init.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
  if (response.status === 404 && (discard || init.method === undefined)) {
    // Only a contract 404 means "nothing stored"; anything else is a failure, never a write.
    if (!decodeErrorBody(body)) return { kind: 'failed' };
    return discard ? { kind: 'discarded' } : { kind: 'none' };
  }
  if (response.status === 409 && init.method === 'PUT') return conflict(body);
  if (response.status === 409 && discard) {
    // A newer draft than the one discarded: nothing was deleted (D8).
    const answer = conflict(body);
    return answer.kind === 'conflict' && answer.currentVersion !== null
      ? answer
      : { kind: 'failed' };
  }
  const draft = response.status === 200 && !discard ? decodeDraft(body) : null;
  return draft ? { kind: 'draft', draft } : { kind: 'failed' };
}

/** GET: the caller's unexpired draft, or `none`. */
export const readDraft = (token: string, signal: AbortSignal) => call(token, { signal });

/**
 * PUT with the version the text is based on (null for a new draft) and this form instance's
 * `writer` id, so the ticket it creates discards its own saves, even one whose answer was lost (D8).
 */
export const saveDraft = (
  token: string,
  version: number | null,
  fields: DraftFields,
  writer: string,
  signal: AbortSignal,
  keepalive = false
) =>
  call(token, {
    method: 'PUT',
    signal,
    keepalive,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ version, fields, writer }),
  });

/**
 * DELETE of the draft at `version` (null: no live draft known). 204 whether or not a draft existed
 * (a canonical 404 counts the same); 409 `conflict`: a newer draft exists and was kept (D8).
 */
export const discardDraft = (token: string, version: number | null, signal: AbortSignal) =>
  call(token, { method: 'DELETE', signal }, version === null ? '' : `?version=${version}`);

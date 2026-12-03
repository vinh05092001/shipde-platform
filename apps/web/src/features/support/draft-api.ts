import type { SupportField } from './support-command';

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';
const DRAFT_URL = '/api/v1/drafts/support_request';

export type DraftFields = Record<SupportField, string>;

/** FormDraft (openapi.yaml) for `support_request`, decoded against the closed schema. */
export interface ServerDraft {
  readonly version: number;
  readonly fields: DraftFields;
  readonly savedAt: string;
}

/** 404 reads as "no draft"; 409 carries the stored version (null when no live draft exists). */
export type DraftAnswer =
  | { kind: 'draft'; draft: ServerDraft }
  | { kind: 'none' }
  | { kind: 'conflict'; currentVersion: number | null }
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

function conflictVersion(body: unknown): number | null | undefined {
  const error = isRecord(body) ? body.error : null;
  if (!isRecord(error) || !isRecord(isRecord(body) ? body.meta : null)) return undefined;
  if (!Object.hasOwn(error, 'current_version')) return undefined;
  const value = error.current_version;
  return value === null || isVersion(value) ? value : undefined;
}

/**
 * One draft request. The status decides first (401/403 never wait for a body that may never
 * arrive); an abort is rethrown so the caller drops the answer.
 */
async function call(token: string, init: RequestInit): Promise<DraftAnswer> {
  let response: Response;
  try {
    response = await fetch(`${API_BASE}${DRAFT_URL}`, {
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
  if (response.status === 404 && init.method === undefined) return { kind: 'none' };
  if (response.status === 204 && init.method === 'DELETE') return { kind: 'none' };
  const body: unknown = await response.json().catch(() => undefined);
  if (init.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
  if (response.status === 409 && init.method === 'PUT') {
    const currentVersion = conflictVersion(body);
    return currentVersion === undefined ? { kind: 'failed' } : { kind: 'conflict', currentVersion };
  }
  const draft = response.status === 200 && init.method !== 'DELETE' ? decodeDraft(body) : null;
  return draft ? { kind: 'draft', draft } : { kind: 'failed' };
}

/** GET: the caller's unexpired draft, or `none`. */
export const readDraft = (token: string, signal: AbortSignal) => call(token, { signal });

/** PUT with the version the text is based on (null for a new draft). */
export const saveDraft = (
  token: string,
  version: number | null,
  fields: DraftFields,
  signal: AbortSignal,
  keepalive = false
) =>
  call(token, {
    method: 'PUT',
    signal,
    keepalive,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ version, fields }),
  });

/** DELETE: 204 whether or not a draft existed. */
export const discardDraft = (token: string, signal: AbortSignal) =>
  call(token, { method: 'DELETE', signal });

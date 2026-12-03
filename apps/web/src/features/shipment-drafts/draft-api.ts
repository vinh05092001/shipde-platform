const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';

export const FEE_PAYERS = ['SHOP', 'RECIPIENT', 'OTHER'] as const;
export const DRAFT_STATUSES = [
  'DRAFT',
  'CREATING',
  'CREATED',
  'CREATE_FAILED',
  'CREATE_OUTCOME_UNKNOWN',
] as const;
export const CONTENT_KEYS = [
  'weight_gram',
  'length_cm',
  'width_cm',
  'height_cm',
  'declared_value_vnd',
  'cod_vnd',
  'fee_payer',
  'note',
] as const;

export interface DraftContent {
  weight_gram: number;
  length_cm: number | null;
  width_cm: number | null;
  height_cm: number | null;
  declared_value_vnd: number;
  cod_vnd: number;
  fee_payer: (typeof FEE_PAYERS)[number];
  note: string | null;
}
export interface ShipmentDraft extends DraftContent {
  id: string;
  source_order_id: string;
  status: (typeof DRAFT_STATUSES)[number];
  version: number;
  created_by: string;
  created_at: string;
  updated_by: string;
  updated_at: string;
}
export interface DraftVersion extends DraftContent {
  version: number;
  created_by: string;
  created_at: string;
}
export interface VersionPage {
  versions: DraftVersion[];
  page: number;
  pageSize: number;
  total: number;
  currentVersion: number;
}
export type DraftPatch = { version: number } & Partial<DraftContent>;

/**
 * Decided from the status line alone. `rejected` (400) and `conflict`/`not_editable` (409) changed
 * nothing; `unavailable` has no usable answer, so a save may or may not have been stored.
 */
export type DraftFailure =
  | 'unauthenticated'
  | 'forbidden'
  | 'not_found'
  | 'rejected'
  | 'conflict'
  | 'not_editable'
  | 'unavailable';

/** Carries a kind, a lookup code and contract facts only; server text is never shown. */
export class DraftError extends Error {
  constructor(
    readonly kind: DraftFailure,
    readonly correlationId: string | null,
    readonly fields: string[] = [],
    readonly currentVersion: number | null = null
  ) {
    super(kind);
    this.name = 'DraftError';
  }
}

type Json = Record<string, unknown>;
const isRecord = (v: unknown): v is Json =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const hasExactly = (v: unknown, keys: readonly string[]): v is Json =>
  isRecord(v) && Object.keys(v).length === keys.length && keys.every((k) => Object.hasOwn(v, k));
const SAFE_ID = /^[A-Za-z0-9._:-]{1,128}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const RFC3339 = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(\.\d{1,9})?(Z|[+-]\d{2}:\d{2})$/;
const isUuid = (v: unknown): v is string => typeof v === 'string' && UUID.test(v);
const int = (v: unknown, min: number, max = Number.MAX_SAFE_INTEGER): v is number =>
  Number.isSafeInteger(v) && (v as number) >= min && (v as number) <= max;

/** Strict RFC 3339 with a real calendar date; Date.parse alone accepts 30 February. */
export function isDateTime(v: unknown): v is string {
  const m = typeof v === 'string' ? RFC3339.exec(v) : null;
  if (!m) return false;
  const [year, month, day, hour, minute, second] = m.slice(1, 7).map(Number);
  const days = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return (
    month >= 1 && month <= 12 && day >= 1 && day <= days && hour < 24 && minute < 60 && second < 60
  );
}

function isContent(v: Json): boolean {
  const dims = [v.length_cm, v.width_cm, v.height_cm];
  return (
    int(v.weight_gram, 1) &&
    (dims.every((d) => d === null) || dims.every((d) => int(d, 1))) &&
    int(v.declared_value_vnd, 0) &&
    int(v.cod_vnd, 0) &&
    FEE_PAYERS.some((p) => p === v.fee_payer) &&
    (v.note === null || (typeof v.note === 'string' && v.note.length > 0))
  );
}

const DRAFT_KEYS = [
  'id',
  'source_order_id',
  'status',
  'version',
  ...CONTENT_KEYS,
  'created_by',
  'created_at',
  'updated_by',
  'updated_at',
];
const VERSION_KEYS = ['version', ...CONTENT_KEYS, 'created_by', 'created_at'];

/** ShipmentDraftEnvelope, closed, and about the draft that was asked for. */
export function decodeDraft(body: unknown, id: string): ShipmentDraft | null {
  if (!hasExactly(body, ['data', 'meta']) || !hasExactly(body.meta, ['correlation_id']))
    return null;
  if (typeof body.meta.correlation_id !== 'string') return null;
  const d = body.data;
  if (!hasExactly(d, DRAFT_KEYS) || !isUuid(d.id) || d.id.toLowerCase() !== id.toLowerCase())
    return null;
  const valid =
    isUuid(d.source_order_id) &&
    DRAFT_STATUSES.some((s) => s === d.status) &&
    int(d.version, 1) &&
    isContent(d) &&
    isUuid(d.created_by) &&
    isDateTime(d.created_at) &&
    isUuid(d.updated_by) &&
    isDateTime(d.updated_at);
  return valid ? (d as unknown as ShipmentDraft) : null;
}

/** ShipmentDraftVersionListResponse, closed, newest first and consistent with its meta. */
export function decodeVersions(body: unknown, page: number, pageSize: number): VersionPage | null {
  if (!hasExactly(body, ['data', 'meta']) || !Array.isArray(body.data)) return null;
  const meta = body.meta;
  const metaKeys = ['correlation_id', 'page', 'page_size', 'total', 'current_version'];
  if (!hasExactly(meta, metaKeys) || typeof meta.correlation_id !== 'string') return null;
  if (meta.page !== page || meta.page_size !== pageSize) return null;
  if (!int(meta.total, 1) || !int(meta.current_version, 1)) return null;
  const rows = body.data as unknown[];
  if (rows.length > pageSize) return null;
  let previous = Infinity;
  for (const row of rows) {
    if (!hasExactly(row, VERSION_KEYS) || !int(row.version, 1) || !isContent(row)) return null;
    if (!isUuid(row.created_by) || !isDateTime(row.created_at)) return null;
    if (row.version >= previous || row.version > meta.current_version) return null;
    previous = row.version;
  }
  return {
    versions: rows as DraftVersion[],
    page,
    pageSize,
    total: meta.total,
    currentVersion: meta.current_version,
  };
}

const KIND_BY_STATUS: Record<number, DraftFailure> = {
  400: 'rejected',
  401: 'unauthenticated',
  403: 'forbidden',
  404: 'not_found',
  409: 'conflict',
};

function correlationOf(body: unknown, res: Response): string | null {
  const meta = isRecord(body) && isRecord(body.meta) ? body.meta : null;
  if (typeof meta?.correlation_id === 'string' && SAFE_ID.test(meta.correlation_id))
    return meta.correlation_id;
  const header = res.headers.get('x-correlation-id');
  return header && SAFE_ID.test(header) ? header : null;
}

/** The failure facts the UI may use: known field names, the 409 code and current_version. */
function failureFrom(kind: DraftFailure, body: unknown, cid: string | null): DraftError {
  const error = isRecord(body) && isRecord(body.error) ? body.error : null;
  const list: unknown[] = Array.isArray(error?.fields) ? error.fields : [];
  const fields = list
    .map((f) => (isRecord(f) && typeof f.field === 'string' ? f.field : ''))
    .filter((f) => f === 'body' || CONTENT_KEYS.some((k) => k === f));
  if (kind === 'rejected' && list.some((f) => isRecord(f) && f.code === 'NO_CHANGES'))
    fields.push('NO_CHANGES');
  if (kind === 'conflict' && error?.code === 'SHIPMENT_NOT_EDITABLE')
    return new DraftError('not_editable', cid);
  if (kind === 'conflict') {
    const current = error?.current_version;
    return new DraftError('conflict', cid, [], int(current, 1) ? current : null);
  }
  return new DraftError(kind, cid, [...new Set(fields)]);
}

/**
 * One call. `onStatus` sees the status line before the body is read, so a 403 locks and a 401
 * signs out even if the body is slow or broken. A lost connection is `unavailable`; an abort is
 * rethrown for the caller to drop.
 */
async function call(
  token: string,
  path: string,
  init: RequestInit,
  onStatus: (status: number) => void
): Promise<{ status: number; body: unknown; cid: string | null }> {
  let res: Response;
  try {
    res = await fetch(`${API_BASE}/api/v1/shipment-drafts/${path}`, {
      ...init,
      cache: 'no-store',
      headers: { Accept: 'application/json', Authorization: `Bearer ${token}`, ...init.headers },
    });
  } catch (error) {
    if (init.signal?.aborted) throw error;
    throw new DraftError('unavailable', null);
  }
  onStatus(res.status);
  const failure = res.ok ? null : (KIND_BY_STATUS[res.status] ?? 'unavailable');
  const body: unknown = await res.json().catch(() => null);
  if (init.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
  const cid = correlationOf(body, res);
  if (failure) throw failureFrom(failure, body, cid);
  return { status: res.status, body, cid };
}

export async function fetchDraft(
  token: string,
  id: string,
  signal: AbortSignal,
  onStatus: (status: number) => void
): Promise<ShipmentDraft> {
  const { status, body, cid } = await call(token, encodeURIComponent(id), { signal }, onStatus);
  const draft = status === 200 ? decodeDraft(body, id) : null;
  if (!draft) throw new DraftError('unavailable', cid);
  return draft;
}

/** PATCH updateShipmentDraft; the saved draft must be the next version of the same draft. */
export async function saveDraft(
  token: string,
  id: string,
  patch: DraftPatch,
  signal: AbortSignal,
  onStatus: (status: number) => void
): Promise<ShipmentDraft> {
  const { status, body, cid } = await call(
    token,
    encodeURIComponent(id),
    {
      method: 'PATCH',
      signal,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    },
    onStatus
  );
  const draft = status === 200 ? decodeDraft(body, id) : null;
  if (!draft || draft.version !== patch.version + 1) throw new DraftError('unavailable', cid);
  return draft;
}

export async function fetchVersions(
  token: string,
  id: string,
  page: number,
  pageSize: number,
  signal: AbortSignal,
  onStatus: (status: number) => void
): Promise<VersionPage> {
  const path = `${encodeURIComponent(id)}/versions?page=${page}&page_size=${pageSize}`;
  const { status, body, cid } = await call(token, path, { signal }, onStatus);
  const result = status === 200 ? decodeVersions(body, page, pageSize) : null;
  if (!result) throw new DraftError('unavailable', cid);
  return result;
}

import { sessionFetch as fetch } from '@/lib/session-transport';
import { decodeCommand, isUuid, type CreateCommand } from '../shipment-create/create-api';
import { isDateTime } from '../shipment-drafts/date-time';

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';
const JOBS = `${API_BASE}/api/v1/shipment-drafts/bulk-create-jobs`;

/** ShipmentBulkCreateRowInput. */
export interface BulkRowInput {
  draft_id: string;
  version: number;
  carrier_account_id: string;
}
/** D17: the key and rows this tab sent, and the job id once the start was answered. */
export interface FrozenBatch {
  key: string;
  rows: BulkRowInput[];
  jobId: string | null;
}
export interface RowError {
  status: number;
  code: string;
  message: string;
  retryable: boolean;
  next_action: string | null;
  fields: { field: string; code: string }[];
  current_version: number | null;
}
type RowBase = { index: number; draft_id: string };
export type BulkRow = RowBase &
  (
    | { outcome: 'COMMAND'; command: CreateCommand; error: null }
    | { outcome: 'REJECTED'; command: null; error: RowError }
    | { outcome: 'NOT_CONFIRMED'; command: null; error: RowError }
  );
export const SUMMARY_KEYS = [
  ...['total', 'created', 'create_failed', 'outcome_unknown'],
  ...['creating', 'rejected', 'not_confirmed'],
] as const;
export type BulkSummary = Record<(typeof SUMMARY_KEYS)[number], number>;
export interface BulkJob {
  job_id: string;
  status: 'RUNNING' | 'STALLED' | 'COMPLETED';
  next_action: 'POLL' | 'REPEAT_BATCH' | null;
  progress: { processed: number; total: number };
  summary: BulkSummary | null;
  rows: BulkRow[];
  created_at: string;
  completed_at: string | null;
}

/** Decided from the status line alone; `unknown` is no answer, a 5xx or a body that is not the job. */
export type BulkFailure =
  | 'unauthenticated'
  | 'forbidden'
  | 'rejected'
  | 'key_conflict'
  | 'not_found'
  | 'unknown';

export class BulkError extends Error {
  constructor(
    readonly kind: BulkFailure,
    readonly correlationId: string | null
  ) {
    super(kind);
    this.name = 'BulkError';
  }
}

type Json = Record<string, unknown>;
const isRecord = (v: unknown): v is Json =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const closed = (v: unknown, keys: readonly string[]): v is Json =>
  isRecord(v) && Object.keys(v).length === keys.length && keys.every((k) => Object.hasOwn(v, k));
const count = (v: unknown, max = 100) =>
  Number.isSafeInteger(v) && (v as number) >= 0 && (v as number) <= max;
const SAFE_ID = /^[A-Za-z0-9._:-]{1,128}$/;
const ROW_KEYS = ['index', 'draft_id', 'outcome', 'command', 'error'];
const ERROR_KEYS = ['status', 'code', 'message', 'retryable', 'next_action', 'fields'];
const JOB_KEYS = ['job_id', 'status', 'next_action', 'progress', 'summary', 'rows'];

function decodeError(e: unknown): RowError | null {
  if (!closed(e, [...ERROR_KEYS, 'current_version'])) return null;
  const v = e.current_version;
  const ok =
    Number.isSafeInteger(e.status) &&
    (e.status as number) >= 400 &&
    (e.status as number) <= 599 &&
    typeof e.code === 'string' &&
    typeof e.message === 'string' &&
    typeof e.retryable === 'boolean' &&
    (e.next_action === null || typeof e.next_action === 'string') &&
    Array.isArray(e.fields) &&
    e.fields.every((f) => closed(f, ['field', 'code']) && typeof f.field === 'string') &&
    e.fields.every((f) => typeof (f as Json).code === 'string') &&
    (v === null || (Number.isSafeInteger(v) && (v as number) >= 1));
  return ok ? (e as unknown as RowError) : null;
}

/** One stored row: the frozen row at its index, a command of exactly that row, or a refusal. */
function decodeRow(r: unknown, sent: BulkRowInput[]): BulkRow | null {
  if (!closed(r, ROW_KEYS) || !Number.isSafeInteger(r.index)) return null;
  const row = sent[r.index as number];
  if (!row || !isUuid(r.draft_id) || r.draft_id.toLowerCase() !== row.draft_id.toLowerCase())
    return null;
  if (r.outcome === 'COMMAND') {
    const envelope = { data: r.command, meta: { correlation_id: '' } };
    const command = r.error === null ? decodeCommand(envelope, row.draft_id, row) : null;
    return command ? ({ ...r, command } as BulkRow) : null;
  }
  if (r.outcome !== 'REJECTED' && r.outcome !== 'NOT_CONFIRMED') return null;
  return r.command === null && decodeError(r.error) ? (r as unknown as BulkRow) : null;
}

/** The summary the API derives from the answered rows (A1 D4); anything else is not this job. */
export function summarize(rows: BulkRow[]): BulkSummary {
  const sum = Object.fromEntries(SUMMARY_KEYS.map((k) => [k, 0])) as BulkSummary;
  sum.total = rows.length;
  for (const row of rows) {
    if (row.outcome === 'REJECTED') sum.rejected++;
    else if (row.outcome === 'NOT_CONFIRMED') sum.not_confirmed++;
    else if (row.command.status === 'CREATED') sum.created++;
    else if (row.command.status === 'CREATE_FAILED') sum.create_failed++;
    else if (row.command.status === 'CREATING') sum.creating++;
    else sum.outcome_unknown++;
  }
  return sum;
}

/**
 * D20: ShipmentBulkCreateJobEnvelope, closed, and the job of this batch: the expected id on a read,
 * the frozen row count, rows in strictly increasing index order matching the frozen rows, and a
 * status, next action, summary and completion that agree with those rows.
 */
export function decodeJob(body: unknown, sent: BulkRowInput[], jobId: string | null) {
  if (!closed(body, ['data', 'meta']) || !isRecord(body.meta)) return null;
  const j = body.data;
  if (!closed(j, [...JOB_KEYS, 'created_at', 'completed_at']) || !isUuid(j.job_id)) return null;
  if (jobId !== null && j.job_id.toLowerCase() !== jobId.toLowerCase()) return null;
  if (!closed(j.progress, ['processed', 'total']) || !Array.isArray(j.rows)) return null;
  const rows = j.rows.map((r) => decodeRow(r, sent));
  if (rows.some((r) => r === null)) return null;
  const answered = rows as BulkRow[];
  if (answered.some((r, i) => i > 0 && r.index <= answered[i - 1].index)) return null;
  const { processed, total } = j.progress;
  if (!count(processed) || total !== sent.length || processed !== answered.length) return null;
  const unconfirmed = answered.some((r) => r.outcome === 'NOT_CONFIRMED');
  const next = {
    RUNNING: 'POLL',
    STALLED: 'REPEAT_BATCH',
    COMPLETED: unconfirmed ? 'REPEAT_BATCH' : null,
  };
  const status = j.status as BulkJob['status'];
  if (!Object.hasOwn(next, status) || next[status] !== j.next_action) return null;
  const done = status === 'COMPLETED';
  if (done ? processed !== total || !isDateTime(j.completed_at) : j.completed_at !== null)
    return null;
  const expected = answered.length ? summarize(answered) : null;
  const sum = j.summary;
  const sameSum =
    expected === null
      ? sum === null
      : closed(sum, SUMMARY_KEYS) && SUMMARY_KEYS.every((k) => sum[k] === expected[k]);
  if (!sameSum || !isDateTime(j.created_at)) return null;
  return { ...(j as unknown as BulkJob), rows: answered };
}

function correlationOf(body: unknown, res: Response): string | null {
  const meta = isRecord(body) && isRecord(body.meta) ? body.meta : null;
  if (typeof meta?.correlation_id === 'string' && SAFE_ID.test(meta.correlation_id))
    return meta.correlation_id;
  const header = res.headers.get('x-correlation-id');
  return header && SAFE_ID.test(header) ? header : null;
}

/** The failure kind of a non-2xx answer of the two job routes. */
export function failureOf(status: number, cid: string | null): BulkError {
  const kinds: Record<number, BulkFailure> = {
    400: 'rejected',
    401: 'unauthenticated',
    403: 'forbidden',
    404: 'not_found',
    409: 'key_conflict',
    413: 'rejected',
  };
  return new BulkError(Object.hasOwn(kinds, status) ? kinds[status] : 'unknown', cid);
}

async function call(
  token: string,
  url: string,
  init: RequestInit,
  expect: number,
  decode: (body: unknown) => BulkJob | null,
  signal: AbortSignal,
  onStatus: (status: number) => void
): Promise<BulkJob> {
  let res: Response;
  const headers = { Accept: 'application/json', Authorization: `Bearer ${token}` };
  try {
    res = await fetch(url, {
      ...init,
      signal,
      cache: 'no-store',
      headers: { ...headers, ...(init.headers as Record<string, string>) },
    });
  } catch (error) {
    if (signal.aborted) throw error;
    throw new BulkError('unknown', null);
  }
  onStatus(res.status);
  const body: unknown = await res.json().catch(() => null);
  if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
  const cid = correlationOf(body, res);
  if (!res.ok) throw failureOf(res.status, cid);
  const job = res.status === expect ? decode(body) : null;
  if (!job) throw new BulkError('unknown', cid);
  return job;
}

/** POST startShipmentBulkCreateJob with the frozen key and rows, unchanged (D17, D18). */
export function startJob(
  token: string,
  frozen: FrozenBatch,
  signal: AbortSignal,
  onStatus: (status: number) => void
): Promise<BulkJob> {
  const init = {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': frozen.key },
    body: JSON.stringify({ rows: frozen.rows }),
  };
  const decode = (b: unknown) => decodeJob(b, frozen.rows, frozen.jobId);
  return call(token, JOBS, init, 202, decode, signal, onStatus);
}

/** GET getShipmentBulkCreateJob for the frozen job. */
export function readJob(
  token: string,
  frozen: FrozenBatch & { jobId: string },
  signal: AbortSignal,
  onStatus: (status: number) => void
): Promise<BulkJob> {
  const url = `${JOBS}/${encodeURIComponent(frozen.jobId)}`;
  const decode = (b: unknown) => decodeJob(b, frozen.rows, frozen.jobId);
  return call(token, url, { method: 'GET' }, 200, decode, signal, onStatus);
}

/** 39 characters, inside the 16–128 key range; getRandomValues works outside secure contexts. */
export function newBulkKey(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return `shp03b-${Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')}`;
}

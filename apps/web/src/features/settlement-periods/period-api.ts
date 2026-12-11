import { sessionFetch as fetch } from '@/lib/session-transport';
import type { AuditPeriodInput, AuditPeriodReopenInput, SettlementPeriod } from '@shipde/contracts';

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';
export const PAGE_SIZE = 50;

export type ReopenReason = AuditPeriodReopenInput['reason_code'];
export const REASONS: readonly ReopenReason[] = [
  'LATE_CARRIER_DATA',
  'BANK_CORRECTION',
  'AUDIT_CORRECTION',
  'OTHER',
];
/** A close carries no body; a reopen carries the A1 D4 reason and note. */
export type Command =
  | { action: 'close' }
  | { action: 'reopen'; reason: ReopenReason; note: string };

export type FailureKind =
  | 'session'
  | 'forbidden'
  | 'not-found'
  | 'invalid'
  | 'already-closed'
  | 'already-open'
  | 'overlap'
  | 'unavailable';

/** D16: a failure is a kind and a lookup code; server text is never kept. */
export class PeriodError extends Error {
  constructor(
    readonly kind: FailureKind,
    readonly correlationId: string | null
  ) {
    super(kind);
    this.name = 'PeriodError';
  }
}

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const exactly = (v: Json, keys: readonly string[]) =>
  Object.keys(v).length === keys.length && keys.every((k) => Object.hasOwn(v, k));
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SAFE_ID = /^[A-Za-z0-9._:-]{1,128}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const isUuid = (v: unknown) => typeof v === 'string' && UUID.test(v);
const isTime = (v: unknown) => typeof v === 'string' && !Number.isNaN(Date.parse(v));
const PERIOD_KEYS =
  'id carrier_account_id period_start period_end status closed_at closed_by created_by created_at'.split(
    ' '
  );

/** A1 D1: OPEN exactly while closed_at and closed_by are null. */
export function isPeriod(v: unknown): v is SettlementPeriod {
  if (!isObject(v) || !exactly(v, PERIOD_KEYS)) return false;
  const open = v.status === 'OPEN';
  if (!open && v.status !== 'CLOSED') return false;
  return (
    isUuid(v.id) &&
    isUuid(v.carrier_account_id) &&
    typeof v.period_start === 'string' &&
    typeof v.period_end === 'string' &&
    DATE.test(v.period_start) &&
    DATE.test(v.period_end) &&
    v.period_end >= v.period_start &&
    (open
      ? v.closed_at === null && v.closed_by === null
      : isTime(v.closed_at) && isUuid(v.closed_by)) &&
    isUuid(v.created_by) &&
    isTime(v.created_at)
  );
}

function correlationOf(res: Response, body: unknown): string | null {
  const meta = isObject(body) && isObject(body.meta) ? body.meta.correlation_id : null;
  const id = typeof meta === 'string' ? meta : res.headers.get('x-correlation-id');
  return id && SAFE_ID.test(id) ? id : null;
}

/** D16: by status line; a 409 by its code. */
export function failureOf(status: number, body: unknown): FailureKind {
  if (status === 409) {
    const code = isObject(body) && isObject(body.error) ? body.error.code : null;
    if (code === 'PERIOD_CLOSED') return 'already-closed';
    if (code === 'PERIOD_NOT_CLOSED') return 'already-open';
    if (code === 'PERIOD_OVERLAP') return 'overlap';
    return 'unavailable';
  }
  const byStatus: Record<number, FailureKind> = {
    400: 'invalid',
    401: 'session',
    403: 'forbidden',
    404: 'not-found',
    413: 'invalid',
  };
  return byStatus[status] ?? 'unavailable';
}

async function call(
  token: string,
  path: string,
  init: RequestInit,
  signal: AbortSignal,
  expectedStatus = 200
) {
  let res: Response;
  try {
    res = await fetch(`${API_BASE}/api/v1${path}`, {
      ...init,
      cache: 'no-store',
      signal,
      headers: { Accept: 'application/json', Authorization: `Bearer ${token}`, ...init.headers },
    });
  } catch (error) {
    if (signal.aborted) throw error;
    throw new PeriodError('unavailable', null);
  }
  const body: unknown = await res.json().catch(() => null);
  if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
  const correlationId = correlationOf(res, body);
  if (res.status !== expectedStatus)
    throw new PeriodError(failureOf(res.status, body), correlationId);
  return { body, correlationId };
}

/** `GET /audit-periods`: one page; the meta must echo the asked page and size. */
export async function listPeriods(token: string, page: number, signal: AbortSignal) {
  const query = new URLSearchParams({ page: String(page), page_size: String(PAGE_SIZE) });
  const { body, correlationId } = await call(token, `/audit-periods?${query}`, {}, signal);
  const meta = isObject(body) && isObject(body.meta) ? body.meta : null;
  const valid =
    isObject(body) &&
    exactly(body, ['data', 'meta']) &&
    meta !== null &&
    exactly(meta, ['correlation_id', 'page', 'page_size']) &&
    meta.page === page &&
    meta.page_size === PAGE_SIZE &&
    Array.isArray(body.data) &&
    body.data.length <= PAGE_SIZE &&
    body.data.every(isPeriod);
  if (!valid) throw new PeriodError('unavailable', correlationId);
  return body.data as SettlementPeriod[];
}

/**
 * D14/D15: POST close or reopen with the held key. Only a decoded answer for the same period with
 * the status the command leads to is a success; anything else is an unknown outcome.
 */
export async function sendCommand(
  token: string,
  periodId: string,
  command: Command,
  key: string,
  signal: AbortSignal
): Promise<{ period: SettlementPeriod; correlationId: string | null }> {
  const body =
    command.action === 'close'
      ? {}
      : ({ reason_code: command.reason, note: command.note } satisfies AuditPeriodReopenInput);
  const path = `/audit-periods/${encodeURIComponent(periodId)}/${command.action}`;
  const headers = { 'Content-Type': 'application/json', 'Idempotency-Key': key };
  const answer = await call(
    token,
    path,
    { method: 'POST', headers, body: JSON.stringify(body) },
    signal
  );
  const data =
    isObject(answer.body) && exactly(answer.body, ['data', 'meta']) ? answer.body.data : null;
  const expected = command.action === 'close' ? 'CLOSED' : 'OPEN';
  if (
    !isPeriod(data) ||
    data.id.toLowerCase() !== periodId.toLowerCase() ||
    data.status !== expected
  )
    throw new PeriodError('unavailable', answer.correlationId);
  return { period: data, correlationId: answer.correlationId };
}

/** `randomUUID` only exists on secure origins; `getRandomValues` works everywhere. */
export const newKey = () =>
  `web-period-${Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('')}`;

export type HeldKey = { key: string; command: string };

/** D14: the held key is reused only for the identical command; any change mints a new one. */
export function keyFor(held: HeldKey | null, command: Command): HeldKey {
  const fingerprint = JSON.stringify(
    command.action === 'close' ? ['close'] : ['reopen', command.reason, command.note]
  );
  return held?.command === fingerprint ? held : { key: newKey(), command: fingerprint };
}

/** D14: only an unknown outcome keeps the key; a definite answer drops it. */
export const keepsKey = (kind: FailureKind) => kind === 'unavailable';
/** D16: the period changed or vanished elsewhere, so the list is read again. */
export const reloadsList = (kind: FailureKind) =>
  kind === 'not-found' || kind === 'already-closed' || kind === 'already-open';

/** The A1 D4 rule: Unicode control characters (Cc), line breaks included. */
const CONTROL = /\p{Cc}/u;

/** D17: the A1 D4 note rule in the browser; the message names the field, never its value. */
export function noteProblem(note: string): string | null {
  const nfc = note.normalize('NFC');
  if (nfc.trim() === '') return 'Ghi chú: bắt buộc nhập.';
  if (CONTROL.test(nfc)) return 'Ghi chú: không được chứa ký tự điều khiển hoặc xuống dòng.';
  if ([...nfc].length > 500) return 'Ghi chú: tối đa 500 ký tự.';
  return null;
}

/** Only the 201 for these exact dates and account proves that this create succeeded. */
export async function createPeriod(
  token: string,
  input: AuditPeriodInput,
  key: string,
  signal: AbortSignal
) {
  const { body, correlationId } = await call(
    token,
    '/audit-periods',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key },
      body: JSON.stringify(input),
    },
    signal,
    201
  );
  const period =
    isObject(body) &&
    exactly(body, ['data', 'meta']) &&
    isObject(body.meta) &&
    exactly(body.meta, ['correlation_id']) &&
    typeof body.meta.correlation_id === 'string' &&
    SAFE_ID.test(body.meta.correlation_id)
      ? body.data
      : null;
  if (
    !isPeriod(period) ||
    period.status !== 'OPEN' ||
    period.carrier_account_id.toLowerCase() !== input.carrier_account_id.toLowerCase() ||
    period.period_start !== input.period_start ||
    period.period_end !== input.period_end
  ) {
    throw new PeriodError('unavailable', correlationId);
  }
  return { period, correlationId };
}

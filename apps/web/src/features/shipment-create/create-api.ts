import { sessionFetch as fetch } from '@/lib/session-transport';
import { isDateTime } from '../shipment-drafts/date-time';

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';

type NextAction =
  | 'WAIT_FOR_RESULT'
  | 'REMOTE_RECONCILIATION'
  | 'MANUAL_RECONCILIATION'
  | 'CREATE_NEW_DRAFT';
type FailureCode =
  | 'QUOTE_EXPIRED'
  | 'QUOTE_ROUTE_UNSUPPORTED'
  | 'CARRIER_REJECTED'
  | 'CARRIER_AUTH_REQUIRED'
  | 'CARRIER_UNSUPPORTED'
  | 'CARRIER_UNAVAILABLE'
  | 'CONFIRMED_NOT_CREATED';
const FAILURE_CODES: readonly string[] =
  'CARRIER_REJECTED CARRIER_AUTH_REQUIRED CARRIER_UNSUPPORTED CARRIER_UNAVAILABLE CONFIRMED_NOT_CREATED QUOTE_EXPIRED QUOTE_ROUTE_UNSUPPORTED'.split(
    ' '
  );

/** ShipmentCreateInput: the draft version being booked and the carrier account. */
export interface CreateBody {
  version: number;
  quote_snapshot_id?: string;
  carrier_account_id: string;
}
/** One command as the screen sends it, every time: the same key with the same body (D17). */
export interface FrozenCommand {
  key: string;
  body: CreateBody;
}
export interface CreateCommand {
  command_id: string;
  draft_id: string;
  draft_version: number;
  carrier_account_id: string;
  client_reference: string;
  status: 'CREATING' | 'CREATED' | 'CREATE_FAILED' | 'CREATE_OUTCOME_UNKNOWN';
  attempt: number;
  waybill_code: string | null;
  shipment_id: string | null;
  failure_code: FailureCode | null;
  next_action: NextAction | null;
  created_at: string;
  updated_at: string;
}

/**
 * Decided from the status line and the error code alone; server text is never shown.
 * `unknown`: no answer, 5xx, any status not listed, or a 200 that is not this command.
 */
export type CreateFailure =
  | 'unauthenticated'
  | 'forbidden'
  | 'not_found'
  | 'rejected'
  | 'account_not_usable'
  | 'stale'
  | 'exists'
  | 'quote_expired'
  | 'key_conflict'
  | 'unsupported'
  | 'address_recipient'
  | 'address_pickup'
  | 'carrier_unavailable'
  | 'unknown';

export class CreateError extends Error {
  constructor(
    readonly kind: CreateFailure,
    readonly correlationId: string | null,
    readonly currentVersion: number | null = null
  ) {
    super(kind);
    this.name = 'CreateError';
  }
}

type Json = Record<string, unknown>;
const isRecord = (v: unknown): v is Json =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (v: unknown): v is string => typeof v === 'string' && UUID.test(v);
const same = (a: unknown, b: string) => isUuid(a) && a.toLowerCase() === b.toLowerCase();
const SAFE_ID = /^[A-Za-z0-9._:-]{1,128}$/;
const COMMAND_KEYS = [
  ...['command_id', 'draft_id', 'draft_version', 'carrier_account_id', 'client_reference'],
  ...['status', 'attempt', 'waybill_code', 'shipment_id', 'failure_code', 'next_action'],
  ...['created_at', 'updated_at'],
];
/** The next action each status allows (ShipmentCreateCommand.next_action). */
const NEXT_BY_STATUS: Record<CreateCommand['status'], readonly (string | null)[]> = {
  CREATED: [null],
  CREATE_FAILED: ['CREATE_NEW_DRAFT'],
  CREATING: ['WAIT_FOR_RESULT'],
  CREATE_OUTCOME_UNKNOWN: ['REMOTE_RECONCILIATION', 'MANUAL_RECONCILIATION'],
};

/**
 * ShipmentCreateCommandEnvelope, closed, and the command of exactly this draft and body: a waybill
 * exactly when CREATED, a known failure code exactly when CREATE_FAILED, a next action its status
 * allows. Anything else is not a recorded answer.
 */
export function decodeCommand(body: unknown, draftId: string, sent: CreateBody) {
  if (!isRecord(body) || Object.keys(body).length !== 2 || !isRecord(body.meta)) return null;
  if (typeof body.meta.correlation_id !== 'string') return null;
  const c = body.data;
  if (!isRecord(c) || Object.keys(c).length !== COMMAND_KEYS.length) return null;
  if (!COMMAND_KEYS.every((k) => Object.hasOwn(c, k))) return null;
  const status = c.status as CreateCommand['status'];
  const allowed = Object.hasOwn(NEXT_BY_STATUS, status) ? NEXT_BY_STATUS[status] : null;
  const created = status === 'CREATED';
  const failed = status === 'CREATE_FAILED';
  const valid =
    isUuid(c.command_id) &&
    same(c.draft_id, draftId) &&
    c.draft_version === sent.version &&
    same(c.carrier_account_id, sent.carrier_account_id) &&
    typeof c.client_reference === 'string' &&
    /^SD[0-9A-F]{32}$/.test(c.client_reference) &&
    allowed !== null &&
    allowed.includes(c.next_action as string | null) &&
    Number.isSafeInteger(c.attempt) &&
    (c.attempt as number) >= 1 &&
    (c.attempt as number) <= 3 &&
    (created
      ? typeof c.waybill_code === 'string' && c.waybill_code !== ''
      : c.waybill_code === null) &&
    (c.shipment_id === null || (created && isUuid(c.shipment_id))) &&
    (failed ? FAILURE_CODES.includes(c.failure_code as string) : c.failure_code === null) &&
    isDateTime(c.created_at) &&
    isDateTime(c.updated_at);
  return valid ? (c as unknown as CreateCommand) : null;
}

/** The answer's correlation id, from the envelope or the header, when it is a safe id. */
export function correlationOf(body: unknown, res: Response): string | null {
  const meta = isRecord(body) && isRecord(body.meta) ? body.meta : null;
  if (typeof meta?.correlation_id === 'string' && SAFE_ID.test(meta.correlation_id))
    return meta.correlation_id;
  const header = res.headers.get('x-correlation-id');
  return header && SAFE_ID.test(header) ? header : null;
}

/** The failure kind of a non-2xx answer (createShipmentFromDraft responses). */
export function failureOf(status: number, body: unknown, cid: string | null): CreateError {
  const error = isRecord(body) && isRecord(body.error) ? body.error : null;
  const code = typeof error?.code === 'string' ? error.code : '';
  const fields: unknown[] = Array.isArray(error?.fields) ? error.fields : [];
  if (status === 401) return new CreateError('unauthenticated', cid);
  if (status === 403) return new CreateError('forbidden', cid);
  if (status === 404) return new CreateError('not_found', cid);
  if (status === 400) {
    const unusable = fields.some((f) => isRecord(f) && f.code === 'ACCOUNT_NOT_USABLE');
    return new CreateError(unusable ? 'account_not_usable' : 'rejected', cid);
  }
  if (status === 409 && code === 'QUOTE_EXPIRED') return new CreateError('quote_expired', cid);
  if (status === 409 && code === 'VERSION_CONFLICT') {
    const current = error?.current_version;
    const version = Number.isSafeInteger(current) && (current as number) >= 1 ? current : null;
    return new CreateError('stale', cid, version as number | null);
  }
  if (status === 409)
    return new CreateError(code === 'SHIPMENT_CREATE_EXISTS' ? 'exists' : 'key_conflict', cid);
  if (status === 422 && code === 'CARRIER_UNAVAILABLE')
    return new CreateError('carrier_unavailable', cid);
  if (status === 422 && code === 'CARRIER_ADDRESS_NOT_MAPPED') {
    const pickup = fields.some(
      (f) => isRecord(f) && typeof f.field === 'string' && f.field.startsWith('pickup_address')
    );
    return new CreateError(pickup ? 'address_pickup' : 'address_recipient', cid);
  }
  if (status === 422) return new CreateError('unsupported', cid);
  return new CreateError('unknown', cid);
}

/**
 * POST createShipmentFromDraft with the frozen key and body. `onStatus` sees the status line before
 * the body is read. A lost connection is `unknown`; an abort is rethrown for the caller to drop.
 */
export async function sendCreate(
  token: string,
  draftId: string,
  frozen: FrozenCommand,
  signal: AbortSignal,
  onStatus: (status: number) => void
): Promise<CreateCommand> {
  let res: Response;
  try {
    res = await fetch(`${API_BASE}/api/v1/shipment-drafts/${encodeURIComponent(draftId)}/create`, {
      method: 'POST',
      signal,
      cache: 'no-store',
      headers: {
        Accept: 'application/json',
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        'Idempotency-Key': frozen.key,
      },
      body: JSON.stringify(frozen.body),
    });
  } catch (error) {
    if (signal.aborted) throw error;
    throw new CreateError('unknown', null);
  }
  onStatus(res.status);
  const body: unknown = await res.json().catch(() => null);
  if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
  const cid = correlationOf(body, res);
  if (!res.ok) throw failureOf(res.status, body, cid);
  const command = res.status === 200 ? decodeCommand(body, draftId, frozen.body) : null;
  if (!command) throw new CreateError('unknown', cid);
  return command;
}

/** getRandomValues also works outside secure contexts; 38 characters, inside the 16–128 range. */
export function newCreateKey(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return `shp02-${Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')}`;
}

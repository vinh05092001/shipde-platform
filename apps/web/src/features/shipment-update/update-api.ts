import { sessionFetch as fetch } from '@/lib/session-transport';
import { correlationOf, isUuid } from '../shipment-create/create-api';
import { CONTENT_KEYS, type DraftPatch } from '../shipment-drafts/draft-api';
import { isDateTime } from '../shipment-drafts/date-time';

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';

/** D3: every content field but the note can move the carrier fee. */
export const PRICE_FIELDS: readonly string[] = CONTENT_KEYS.filter((k) => k !== 'note');
const FAILURE_CODES =
  'CARRIER_REJECTED CARRIER_AUTH_REQUIRED CARRIER_UNSUPPORTED CARRIER_UNAVAILABLE UPDATE_NOT_APPLIED'.split(
    ' '
  );
type FailureCode =
  | 'CARRIER_REJECTED'
  | 'CARRIER_AUTH_REQUIRED'
  | 'CARRIER_UNSUPPORTED'
  | 'CARRIER_UNAVAILABLE'
  | 'UPDATE_NOT_APPLIED';

/** ShipmentUpdateInput: the version on screen, the changed fields and, if needed, the requote. */
export type UpdateBody = DraftPatch & { confirm_requote?: true };
/** D15: one key with one body, resent unchanged while its outcome may be recorded. */
export interface FrozenUpdate {
  key: string;
  body: UpdateBody;
}
export interface UpdateCommand {
  command_id: string;
  draft_id: string;
  base_version: number;
  new_version: number;
  status: 'UPDATING' | 'UPDATED' | 'UPDATE_FAILED' | 'UPDATE_OUTCOME_UNKNOWN';
  changed_fields: string[];
  price_affecting: boolean;
  requote_status: 'NOT_NEEDED' | 'PENDING' | 'REQUOTED' | 'REQUOTE_REQUIRED';
  fee_vnd: number | null;
  failure_code: FailureCode | null;
  next_action:
    | 'WAIT_FOR_RESULT'
    | 'REMOTE_RECONCILIATION'
    | 'MANUAL_RECONCILIATION'
    | 'REQUOTE'
    | null;
  created_at: string;
  updated_at: string;
}

/**
 * Decided from the status line and the error code alone; server text is never shown (D16).
 * `past_pickup` is SHIPMENT_NOT_UPDATABLE with CONTACT_CARRIER (A2 D9). `unknown`: no answer, 5xx,
 * an unlisted status or a 200 that is not this command.
 */
export type UpdateFailure =
  | 'unauthenticated'
  | 'forbidden'
  | 'not_found'
  | 'rejected'
  | 'account_not_usable'
  | 'stale'
  | 'requote'
  | 'not_updatable'
  | 'past_pickup'
  | 'in_progress'
  | 'key_conflict'
  | 'unsupported'
  | 'carrier_unavailable'
  | 'unknown';

export class UpdateError extends Error {
  constructor(
    readonly kind: UpdateFailure,
    readonly correlationId: string | null,
    readonly currentVersion: number | null = null,
    readonly fields: string[] = []
  ) {
    super(kind);
    this.name = 'UpdateError';
  }
}

type Json = Record<string, unknown>;
const isRecord = (v: unknown): v is Json =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const COMMAND_KEYS = [
  ...['command_id', 'draft_id', 'base_version', 'new_version', 'status', 'changed_fields'],
  ...['price_affecting', 'requote_status', 'fee_vnd', 'failure_code', 'next_action'],
  ...['created_at', 'updated_at'],
];
const NEXT_BY_STATUS: Record<UpdateCommand['status'], readonly (string | null)[]> = {
  UPDATING: ['WAIT_FOR_RESULT', 'REMOTE_RECONCILIATION'],
  UPDATED: [null, 'REQUOTE'],
  UPDATE_FAILED: [null],
  UPDATE_OUTCOME_UNKNOWN: ['REMOTE_RECONCILIATION', 'MANUAL_RECONCILIATION'],
};

/** The requote status a command's status and price flag allow (FEAT-SHP-05 policy). */
function requoteFits(c: Json, priced: boolean): boolean {
  if (!priced)
    return c.requote_status === 'NOT_NEEDED' && c.fee_vnd === null && c.next_action !== 'REQUOTE';
  if (c.status !== 'UPDATED') return c.requote_status === 'PENDING' && c.fee_vnd === null;
  if (c.requote_status === 'REQUOTED')
    return Number.isSafeInteger(c.fee_vnd) && (c.fee_vnd as number) >= 0 && c.next_action === null;
  return (
    c.requote_status === 'REQUOTE_REQUIRED' && c.fee_vnd === null && c.next_action === 'REQUOTE'
  );
}

/**
 * ShipmentUpdateCommandEnvelope, closed, and the command of exactly this draft and body: the sent
 * version as its base, changed fields inside the sent fields, and a requote, fee, failure code and
 * next action its status allows. Anything else is not a recorded answer.
 */
export function decodeUpdate(body: unknown, draftId: string, sent: UpdateBody) {
  if (!isRecord(body) || Object.keys(body).length !== 2 || !isRecord(body.meta)) return null;
  if (typeof body.meta.correlation_id !== 'string') return null;
  const c = body.data;
  if (!isRecord(c) || Object.keys(c).length !== COMMAND_KEYS.length) return null;
  if (!COMMAND_KEYS.every((k) => Object.hasOwn(c, k))) return null;
  const status = c.status as UpdateCommand['status'];
  const allowed = Object.hasOwn(NEXT_BY_STATUS, status) ? NEXT_BY_STATUS[status] : null;
  const fields = Array.isArray(c.changed_fields) ? (c.changed_fields as unknown[]) : [];
  const priced = fields.some((f) => PRICE_FIELDS.includes(f as string));
  const valid =
    isUuid(c.command_id) &&
    isUuid(c.draft_id) &&
    c.draft_id.toLowerCase() === draftId.toLowerCase() &&
    c.base_version === sent.version &&
    Number.isSafeInteger(c.new_version) &&
    (c.new_version as number) > sent.version &&
    allowed !== null &&
    allowed.includes(c.next_action as string | null) &&
    fields.length > 0 &&
    new Set(fields).size === fields.length &&
    fields.every((f) => typeof f === 'string' && f !== 'version' && Object.hasOwn(sent, f)) &&
    (!priced || sent.confirm_requote === true) &&
    c.price_affecting === priced &&
    requoteFits(c, priced) &&
    (status === 'UPDATE_FAILED'
      ? FAILURE_CODES.includes(c.failure_code as string)
      : c.failure_code === null) &&
    isDateTime(c.created_at) &&
    isDateTime(c.updated_at);
  return valid ? (c as unknown as UpdateCommand) : null;
}

/** The failure kind of a non-2xx answer (updateCreatedShipment responses). */
export function updateFailureOf(status: number, body: unknown, cid: string | null): UpdateError {
  const error = isRecord(body) && isRecord(body.error) ? body.error : null;
  const code = typeof error?.code === 'string' ? error.code : '';
  if (status === 401) return new UpdateError('unauthenticated', cid);
  if (status === 403) return new UpdateError('forbidden', cid);
  if (status === 404) return new UpdateError('not_found', cid);
  if (status === 400) {
    const fields: unknown[] = Array.isArray(error?.fields) ? error.fields : [];
    const unusable = fields.some((f) => isRecord(f) && f.code === 'ACCOUNT_NOT_USABLE');
    return new UpdateError(unusable ? 'account_not_usable' : 'rejected', cid);
  }
  if (status === 409) {
    if (code === 'VERSION_CONFLICT') {
      const v = error?.current_version;
      return new UpdateError(
        'stale',
        cid,
        Number.isSafeInteger(v) && (v as number) >= 1 ? (v as number) : null
      );
    }
    if (code === 'REQUOTE_REQUIRED') {
      const named = Array.isArray(error?.price_affecting_fields)
        ? error.price_affecting_fields
        : [];
      return new UpdateError(
        'requote',
        cid,
        null,
        PRICE_FIELDS.filter((f) => named.includes(f))
      );
    }
    if (code === 'SHIPMENT_NOT_UPDATABLE')
      return new UpdateError(
        error?.next_action === 'CONTACT_CARRIER' ? 'past_pickup' : 'not_updatable',
        cid
      );
    if (code === 'SHIPMENT_UPDATE_IN_PROGRESS') return new UpdateError('in_progress', cid);
    if (code === 'IDEMPOTENCY_CONFLICT') return new UpdateError('key_conflict', cid);
  }
  if (status === 422)
    return new UpdateError(
      code === 'CARRIER_UNAVAILABLE' ? 'carrier_unavailable' : 'unsupported',
      cid
    );
  return new UpdateError('unknown', cid);
}

/**
 * POST updateCreatedShipment with the frozen key and body. `onStatus` sees the status line before
 * the body is read. A lost connection is `unknown`; an abort is rethrown for the caller to drop.
 */
export async function sendUpdate(
  token: string,
  draftId: string,
  frozen: FrozenUpdate,
  signal: AbortSignal,
  onStatus: (status: number) => void
): Promise<UpdateCommand> {
  let res: Response;
  try {
    res = await fetch(`${API_BASE}/api/v1/shipment-drafts/${encodeURIComponent(draftId)}/update`, {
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
    throw new UpdateError('unknown', null);
  }
  onStatus(res.status);
  const body: unknown = await res.json().catch(() => null);
  if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
  const cid = correlationOf(body, res);
  if (!res.ok) throw updateFailureOf(res.status, body, cid);
  const command = res.status === 200 ? decodeUpdate(body, draftId, frozen.body) : null;
  if (!command) throw new UpdateError('unknown', cid);
  return command;
}

/** getRandomValues also works outside secure contexts; 38 characters, inside the 16–128 range. */
export function newUpdateKey(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return `shp05-${Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')}`;
}

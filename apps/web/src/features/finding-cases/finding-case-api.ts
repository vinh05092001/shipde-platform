import type { FindingCase } from '@shipde/contracts';
import { clientRequestId } from '../claim-policies/claim-policies-api';
import {
  ownerEpoch,
  sessionRequest,
  stillOwns,
  type SessionAnswer,
  type SessionOwner,
} from '../claim-policies/session-request';
import { isTimestamp } from '../exceptions/timestamp';

/**
 * Every outcome of one case request (FEAT-CAS-01 Slice B, D12, D13). `case` carries the decoded
 * case (`created` only for a 201 open); `not-opened` is a visible finding without a case;
 * `session` is a 401 for the stored session; `replaced` is an answer for a session another tab
 * replaced; `unknown` is a 5xx, a network failure or an answer outside the contract.
 */
export type CaseKind =
  | 'case'
  | 'not-opened'
  | 'not-found'
  | 'forbidden'
  | 'conflict'
  | 'rejected'
  | 'session'
  | 'replaced'
  | 'unknown';

export interface CaseOutcome {
  kind: CaseKind;
  correlationId: string;
  findingCase?: FindingCase;
  created?: boolean;
}

export const CASE_STATES = [
  'SUSPECTED',
  'NEEDS_DATA',
  'INTERNALLY_VERIFIED',
  'DISMISSED',
  'READY_TO_SUBMIT',
  'SUBMITTED',
  'CARRIER_ACCEPTED_FULL',
  'CARRIER_ACCEPTED_PARTIAL',
  'CARRIER_REJECTED',
  'SUPPLEMENTING',
  'ACCEPTED_UNPAID',
  'PARTIALLY_RECOVERED',
  'RECOVERED_FULL',
  'CLOSED_RECOVERED',
  'CLOSED_UNRECOVERED',
] as const;
export const FINDING_TYPES = [
  'D1_WEIGHT',
  'D2_FREIGHT',
  'D3_SURCHARGE',
  'D4_DUPLICATE',
  'D5_COD_MISMATCH',
  'D6_OVERDUE_COD',
  'D7_MISSING',
  'R1_RETURN_GOODS',
] as const;
export const FINDING_STATUSES = [
  'OPEN',
  'CONFIRMED',
  'DISPUTED',
  'WAIVED',
  'CARRIED_FORWARD',
  'RESOLVED',
] as const;

type Json = Record<string, unknown>;
export const isRecord = (v: unknown): v is Json =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
/** The schemas are closed (additionalProperties: false): exactly these keys. */
export const hasExactly = (v: unknown, keys: readonly string[]): v is Json =>
  isRecord(v) && Object.keys(v).length === keys.length && keys.every((k) => Object.hasOwn(v, k));
const oneOf = (list: readonly string[], v: unknown) => typeof v === 'string' && list.includes(v);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (v: unknown): v is string => typeof v === 'string' && UUID.test(v);
/** Integer VND in 0..9007199254740991 (D5, D14). */
const isVnd = (v: unknown) => Number.isSafeInteger(v) && (v as number) >= 0;
const isLevel = (v: unknown) => v === null || isVnd(v);

const CASE_KEYS = [
  'id',
  'finding_id',
  'status',
  'suspected_vnd',
  'verified_vnd',
  'accepted_vnd',
  'received_vnd',
  'opened_by',
  'opened_at',
  'finding',
];
const FINDING_KEYS = ['type', 'status', 'tracking_code', 'shipment_id'];

const isFinding = (v: unknown) =>
  hasExactly(v, FINDING_KEYS) &&
  oneOf(FINDING_TYPES, v.type) &&
  oneOf(FINDING_STATUSES, v.status) &&
  typeof v.tracking_code === 'string' &&
  isUuid(v.shipment_id);

/** `FindingCaseResponse` exactly as OpenAPI publishes it, for the finding `findingId` (D12). */
export function decodeCase(body: unknown, findingId: string): FindingCase | null {
  if (!hasExactly(body, ['data', 'meta'])) return null;
  const { data, meta } = body;
  if (!hasExactly(meta, ['correlation_id']) || typeof meta.correlation_id !== 'string') return null;
  if (!hasExactly(data, CASE_KEYS)) return null;
  const ok =
    isUuid(data.id) &&
    isUuid(data.finding_id) &&
    data.finding_id.toLowerCase() === findingId.toLowerCase() &&
    oneOf(CASE_STATES, data.status) &&
    isVnd(data.suspected_vnd) &&
    isLevel(data.verified_vnd) &&
    isLevel(data.accepted_vnd) &&
    isLevel(data.received_vnd) &&
    isUuid(data.opened_by) &&
    isTimestamp(data.opened_at) &&
    isFinding(data.finding);
  return ok ? (data as unknown as FindingCase) : null;
}

const SAFE_ID = /^[A-Za-z0-9._:-]{1,128}$/;

/** Body `meta.correlation_id`, else the `x-correlation-id` header, else the request's own. */
export function correlationOf(answer: SessionAnswer, fallback: string): string {
  const meta = isRecord(answer.body) && isRecord(answer.body.meta) ? answer.body.meta : null;
  const id = meta?.correlation_id;
  if (typeof id === 'string' && SAFE_ID.test(id)) return id;
  const header = answer.headerCorrelation;
  return header && SAFE_ID.test(header) ? header : fallback;
}

/** Only `error.code` is read from an error body; `error.message` never is (D12). */
export function codeOf(body: unknown): string {
  const error = isRecord(body) && isRecord(body.error) ? body.error : null;
  return typeof error?.code === 'string' ? error.code : '';
}

/** The outcome of one answer for the finding `findingId` (D12, D13). */
export function outcomeOf(answer: SessionAnswer, findingId: string, fallback: string): CaseOutcome {
  const correlationId = correlationOf(answer, fallback);
  if (answer.outcome === 'replaced') return { kind: 'replaced', correlationId };
  if (answer.outcome === 'expired') return { kind: 'session', correlationId };
  const { status, body } = answer;
  if (status === 200 || status === 201) {
    const findingCase = decodeCase(body, findingId);
    if (!findingCase) return { kind: 'unknown', correlationId };
    return { kind: 'case', correlationId, findingCase, created: status === 201 };
  }
  if (status === 403) return { kind: 'forbidden', correlationId };
  if (status === 404) {
    const kind = codeOf(body) === 'CASE_NOT_OPENED' ? 'not-opened' : 'not-found';
    return { kind, correlationId };
  }
  if (status === 409) return { kind: 'conflict', correlationId };
  if (status === 400) return { kind: 'rejected', correlationId };
  return { kind: 'unknown', correlationId };
}

const casePath = (findingId: string) => `/api/v1/findings/${encodeURIComponent(findingId)}/case`;

/** GET (getFindingCase) or POST without a body (openFindingCase). Never throws but on abort. */
export async function requestCase(
  owner: SessionOwner | null,
  findingId: string,
  method: 'GET' | 'POST',
  signal: AbortSignal
): Promise<CaseOutcome> {
  const fallback = clientRequestId();
  const since = ownerEpoch();
  try {
    const answer = await sessionRequest(owner, casePath(findingId), { method, signal });
    return outcomeOf(answer, findingId, fallback);
  } catch (error) {
    if (signal.aborted) throw error;
    // A network failure: after an owner change it is `replaced`, otherwise unknown (D13).
    if (!stillOwns(owner, since)) return { kind: 'replaced', correlationId: fallback };
    return { kind: 'unknown', correlationId: fallback };
  }
}

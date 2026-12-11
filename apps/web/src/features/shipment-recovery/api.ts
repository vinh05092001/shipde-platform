import { sessionFetch as fetch } from '@/lib/session-transport';
import type {
  ShipmentRecoveryAccount,
  ShipmentRecoveryIssue,
  ShipmentRecoveryPlan,
} from '@shipde/contracts';

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';
const CLIENT_TIMEOUT_MS = 20_000;

export type RecoveryPlan = ShipmentRecoveryPlan;
export type PlanAction = ShipmentRecoveryPlan['actions'][number];
export type RecoveryFailure = 'expired' | 'forbidden' | 'not_found' | 'unavailable';

/** Carries a kind and a lookup code only; server text is never shown. */
export class RecoveryError extends Error {
  constructor(
    readonly kind: RecoveryFailure,
    readonly correlationId: string
  ) {
    super(kind);
    this.name = 'RecoveryError';
  }
}

/** The contract's fixed action order (getShipmentDraftRecovery, D5). */
export const PLAN_ACTIONS: readonly PlanAction[] = [
  'EDIT_INPUT',
  'CONNECT_CARRIER',
  'RETRY',
  'FIX_CONNECTION',
  'CHECK_OPTIONS',
  'KEEP_DRAFT',
  'MANUAL_CARRIER',
];
const ISSUE_FIELDS = [
  'sender_warehouse',
  'recipient_province',
  'recipient_district',
  'recipient_ward',
] as const;
const CARRIERS = ['GHN', 'GHTK', 'VIETTEL_POST', 'JT'] as const;
const OUTCOMES = [
  'CHECKABLE',
  'UNKNOWN_ERROR',
  'ACCOUNT_ACTION_REQUIRED',
  'MANUAL_ONLY',
  'UNSUPPORTED',
  'INPUT_REQUIRED',
] as const;
const REASONS = [
  'TEMPORARILY_UNAVAILABLE',
  'ACCOUNT_NOT_VERIFIED',
  'ACCOUNT_INACTIVE',
  'PARTNER_CONFIRMATION_REQUIRED',
  'UNVERIFIED',
  'OBSERVE_ONLY',
  'ADDRESS_LEVEL_REQUIRED',
  'ROUTE_NOT_SERVED',
  'WEIGHT_LIMIT_EXCEEDED',
  'SIZE_LIMIT_EXCEEDED',
  'COD_LIMIT_EXCEEDED',
  'GOODS_PROHIBITED',
  'GOODS_NOT_ALLOWED_FOR_SERVICE',
  'CARRIER_REJECTED',
] as const;
const ACCOUNT_ACTIONS = ['EDIT_INPUT', 'RETRY', 'FIX_CONNECTION', 'MANUAL_CARRIER'] as const;
const SAFE_ID = /^[A-Za-z0-9._:-]{1,128}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

type Json = Record<string, unknown>;
const isRecord = (v: unknown): v is Json =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const hasExactly = (v: unknown, keys: readonly string[]): v is Json =>
  isRecord(v) && Object.keys(v).length === keys.length && keys.every((k) => Object.hasOwn(v, k));
const oneOf = <T extends string>(v: unknown, values: readonly T[]): v is T =>
  typeof v === 'string' && (values as readonly string[]).includes(v);

/** A real calendar date; Date.parse alone accepts 30 February. */
export function isCalendarDate(v: unknown): v is string {
  const m = typeof v === 'string' ? DATE.exec(v) : null;
  if (!m) return false;
  const [year, month, day] = m.slice(1).map(Number);
  return (
    month >= 1 && month <= 12 && day >= 1 && day <= new Date(Date.UTC(year, month, 0)).getUTCDate()
  );
}

/** Each listed value once, in the order the contract fixes. */
function inOrder<T extends string>(v: unknown, order: readonly T[]): v is T[] {
  if (!Array.isArray(v)) return false;
  let last = -1;
  for (const item of v) {
    const at = (order as readonly unknown[]).indexOf(item);
    if (at <= last) return false;
    last = at;
  }
  return true;
}

function isIssue(v: unknown): v is ShipmentRecoveryIssue {
  return hasExactly(v, ['field', 'code']) && oneOf(v.field, ISSUE_FIELDS) && v.code === 'REQUIRED';
}

function isAccount(v: unknown): v is ShipmentRecoveryAccount {
  if (!hasExactly(v, ['account_id', 'carrier_code', 'outcome', 'reason', 'actions'])) return false;
  return (
    typeof v.account_id === 'string' &&
    UUID.test(v.account_id) &&
    oneOf(v.carrier_code, CARRIERS) &&
    oneOf(v.outcome, OUTCOMES) &&
    (v.reason === null || oneOf(v.reason, REASONS)) &&
    inOrder(v.actions, ACCOUNT_ACTIONS)
  );
}

/** Strict closed-schema decoding of ShipmentRecoveryEnvelope, bound to the draft asked for. */
export function decodePlan(body: unknown, draftId: string): RecoveryPlan | null {
  if (!hasExactly(body, ['data', 'meta']) || !hasExactly(body.meta, ['correlation_id']))
    return null;
  if (typeof body.meta.correlation_id !== 'string' || !SAFE_ID.test(body.meta.correlation_id))
    return null;
  const d = body.data;
  const keys = [
    'draft_id',
    'draft_version',
    'evidence_date',
    'no_option',
    'actions',
    'editable',
    'input_issues',
    'accounts',
  ];
  if (!hasExactly(d, keys)) return null;
  const valid =
    typeof d.draft_id === 'string' &&
    UUID.test(d.draft_id) &&
    d.draft_id.toLowerCase() === draftId.toLowerCase() &&
    Number.isSafeInteger(d.draft_version) &&
    (d.draft_version as number) >= 1 &&
    isCalendarDate(d.evidence_date) &&
    typeof d.no_option === 'boolean' &&
    typeof d.editable === 'boolean' &&
    inOrder(d.actions, PLAN_ACTIONS) &&
    Array.isArray(d.input_issues) &&
    d.input_issues.every(isIssue) &&
    Array.isArray(d.accounts) &&
    d.accounts.length <= 100 &&
    d.accounts.every(isAccount);
  return valid ? (d as unknown as RecoveryPlan) : null;
}

/** The lookup code the status line carries: the API's header, else the client request id. */
function headerCorrelation(res: Response, fallback: string): string {
  const header = res.headers.get('x-correlation-id');
  return header && SAFE_ID.test(header) ? header : fallback;
}

function correlationOf(body: unknown, res: Response, fallback: string): string {
  const meta = isRecord(body) && isRecord(body.meta) ? body.meta.correlation_id : null;
  if (typeof meta === 'string' && SAFE_ID.test(meta)) return meta;
  return headerCorrelation(res, fallback);
}

/** Decided from the status line alone, before any body is read. */
const KIND_BY_STATUS: Record<number, RecoveryFailure> = {
  401: 'expired',
  403: 'forbidden',
  404: 'not_found',
};

/**
 * GET getShipmentDraftRecovery. `onStatus` runs as soon as the status line arrives, so a 403
 * locks (with the header's lookup code) and a 401 signs out even when the body is slow, broken or
 * the request is later dropped.
 * An abort is rethrown for the caller to ignore.
 */
export async function fetchRecoveryPlan(
  token: string,
  draftId: string,
  requestId: string,
  onStatus: (kind: RecoveryFailure, correlationId: string) => void,
  signal: AbortSignal
): Promise<{ plan: RecoveryPlan; correlationId: string }> {
  let res: Response;
  try {
    res = await fetch(
      `${API_BASE}/api/v1/shipment-drafts/${encodeURIComponent(draftId)}/recovery`,
      {
        headers: { Accept: 'application/json', Authorization: `Bearer ${token}` },
        cache: 'no-store',
        signal: AbortSignal.any([signal, AbortSignal.timeout(CLIENT_TIMEOUT_MS)]),
      }
    );
  } catch (error) {
    if (signal.aborted) throw error;
    throw new RecoveryError('unavailable', requestId);
  }
  const failure = res.status === 200 ? null : (KIND_BY_STATUS[res.status] ?? 'unavailable');
  if (failure) onStatus(failure, headerCorrelation(res, requestId));
  const body: unknown = await res.json().catch(() => null);
  if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
  const correlationId = correlationOf(body, res, requestId);
  if (failure) throw new RecoveryError(failure, correlationId);
  const plan = decodePlan(body, draftId);
  if (!plan) throw new RecoveryError('unavailable', correlationId);
  return { plan, correlationId };
}

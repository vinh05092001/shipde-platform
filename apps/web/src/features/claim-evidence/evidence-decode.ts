import type {
  ClaimEvidenceChecklist,
  ClaimEvidenceCompleteness,
  ClaimEvidenceItem,
} from '@shipde/contracts';
import { isDate, isUuid } from '../claim-policies/claim-policies-api';
import { isTimestamp } from '../exceptions/timestamp';

type Json = Record<string, unknown>;
const isRecord = (v: unknown): v is Json =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const hasExactly = (v: Json, keys: readonly string[]) =>
  Object.keys(v).length === keys.length && keys.every((k) => Object.hasOwn(v, k));
const isCount = (v: unknown, max: number): v is number =>
  Number.isInteger(v) && (v as number) >= 0 && (v as number) <= max;

/** The seven `ClaimPolicyEvidence` codes in the fixed checklist order the API returns (D12). */
export const CHECKLIST_ORDER = [
  'PACKING_PHOTO',
  'PACKING_VIDEO',
  'INVOICE',
  'DELIVERY_PROOF',
  'RETURN_RECEIPT_PHOTO',
  'CARRIER_STATEMENT',
  'CORRESPONDENCE',
] as const satisfies readonly ClaimEvidenceItem['code'][];
/** At most this many sources per item; the API says `truncated` when it held back more. */
export const MAX_SOURCES = 20;
const KINDS = ['RETURN_ATTACHMENT', 'RETURN_RECORD', 'TRACKING_EVENT', 'CARRIER_STATEMENT_ROW'];
const REASONS = [
  'NO_APPROVED_POLICY',
  'POLICY_CONFLICT',
  'UNSUPPORTED_CLAIM_TYPE',
  'UNSUPPORTED_CARRIER',
  'POLICY_UNREADABLE',
];
const CLAIM_STATUSES = ['DRAFT', 'SUBMITTED', 'IN_REVIEW', 'ACCEPTED', 'REJECTED', 'CLOSED'];
const DATA_KEYS = [
  'claim_id',
  'shipment_id',
  'claim_type',
  'claim_status',
  'available_count',
  'items',
  'completeness',
] as const;
const COMPLETENESS_KEYS = [
  'verdict',
  'reason',
  'policy_day',
  'policy',
  'required_count',
  'missing',
] as const;

const isSource = (v: unknown) =>
  isRecord(v) &&
  hasExactly(v, ['kind', 'ref_id', 'recorded_at']) &&
  typeof v.kind === 'string' &&
  KINDS.includes(v.kind) &&
  isUuid(v.ref_id) &&
  isTimestamp(v.recorded_at);

/** Item `index` closed and in place: a source exactly when available, truncated only when full. */
function isItem(v: unknown, index: number): v is ClaimEvidenceItem {
  if (!isRecord(v) || !hasExactly(v, ['code', 'available', 'required', 'sources', 'truncated']))
    return false;
  const { sources } = v;
  return (
    v.code === CHECKLIST_ORDER[index] &&
    typeof v.required === 'boolean' &&
    Array.isArray(sources) &&
    sources.length <= MAX_SOURCES &&
    sources.every(isSource) &&
    v.available === sources.length > 0 &&
    typeof v.truncated === 'boolean' &&
    (!v.truncated || sources.length === MAX_SOURCES)
  );
}

function isPolicy(v: unknown) {
  if (!isRecord(v) || !hasExactly(v, ['id', 'version', 'effective_from', 'effective_to']))
    return false;
  const { effective_from: from, effective_to: to } = v;
  return (
    isUuid(v.id) &&
    Number.isSafeInteger(v.version) &&
    (v.version as number) >= 1 &&
    isDate(from) &&
    (to === null || (isDate(to) && to >= from))
  );
}

/**
 * The verdict agrees with the items (D12, the A2 rule D9): UNKNOWN exactly when a reason is set
 * and no policy applies, with nothing required; otherwise the required count and the missing
 * codes are recomputed from the items, and COMPLETE means nothing required is missing.
 */
function isCompleteness(v: unknown, items: ClaimEvidenceItem[]): v is ClaimEvidenceCompleteness {
  if (!isRecord(v) || !hasExactly(v, COMPLETENESS_KEYS) || !isDate(v.policy_day)) return false;
  const { missing } = v;
  if (!Array.isArray(missing) || !isCount(v.required_count, CHECKLIST_ORDER.length)) return false;
  const required = items.filter((i) => i.required);
  if (v.verdict === 'UNKNOWN')
    return (
      typeof v.reason === 'string' &&
      REASONS.includes(v.reason) &&
      v.policy === null &&
      required.length === 0 &&
      v.required_count === 0 &&
      missing.length === 0
    );
  const expected = required.filter((i) => !i.available).map((i) => i.code);
  const verdict = expected.length === 0 ? 'COMPLETE' : 'INCOMPLETE';
  return (
    v.verdict === verdict &&
    v.reason === null &&
    isPolicy(v.policy) &&
    v.required_count === required.length &&
    missing.length === expected.length &&
    missing.every((code, i) => code === expected[i])
  );
}

export interface DecodedEvidence {
  checklist: ClaimEvidenceChecklist;
  evaluatedAt: string;
}

/**
 * `ClaimEvidenceChecklistResponse` exactly as OpenAPI publishes it, for `claimId` and consistent
 * with itself (D12); null for anything else, so an off-contract 200 is never shown as evidence.
 */
export function decodeEvidence(body: unknown, claimId: string): DecodedEvidence | null {
  if (!isRecord(body) || !hasExactly(body, ['data', 'meta'])) return null;
  const { data, meta } = body;
  if (!isRecord(meta) || !hasExactly(meta, ['correlation_id', 'evaluated_at'])) return null;
  if (typeof meta.correlation_id !== 'string' || !isTimestamp(meta.evaluated_at)) return null;
  if (!isRecord(data) || !hasExactly(data, DATA_KEYS)) return null;
  const { items } = data;
  const ok =
    isUuid(data.claim_id) &&
    (data.claim_id as string).toLowerCase() === claimId.toLowerCase() &&
    isUuid(data.shipment_id) &&
    typeof data.claim_type === 'string' &&
    typeof data.claim_status === 'string' &&
    CLAIM_STATUSES.includes(data.claim_status) &&
    Array.isArray(items) &&
    items.length === CHECKLIST_ORDER.length &&
    items.every(isItem) &&
    data.available_count === items.filter((i) => i.available).length &&
    isCompleteness(data.completeness, items);
  if (!ok) return null;
  return { checklist: data as unknown as ClaimEvidenceChecklist, evaluatedAt: meta.evaluated_at };
}

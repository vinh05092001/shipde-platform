import type {
  CarrierStatementImport,
  CarrierStatementPromotedBatch,
  CarrierStatementPromotion,
  SettlementPeriod,
} from '@shipde/contracts';
import { closed, isInt, isObject, isTime, isUuid, oneOf, type Json } from './statement-upload-api';

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

const PERIOD_KEYS = [
  'id',
  'carrier_account_id',
  'period_start',
  'period_end',
  'status',
  'closed_at',
  'closed_by',
  'created_by',
  'created_at',
] as const;

const PERIOD_META_KEYS = ['correlation_id', 'page', 'page_size'] as const;

const PROMOTION_KEYS = [
  'import_id',
  'revision',
  'period_id',
  'raw_source_file_id',
  'promoted_by',
  'promoted_at',
  'batches',
] as const;

const PROMOTED_BATCH_KEYS = [
  'settlement_batch_id',
  'external_batch_ref',
  'line_count',
  'carrier_reported_amount_vnd',
  'outcome',
  'superseded_import_id',
] as const;

export interface ExpectedPeriodPage {
  readonly carrierAccountId: string;
  readonly page: number;
  readonly pageSize: number;
}

export interface ExpectedPromotionIdentity {
  readonly importId: string;
  readonly revision: number;
  readonly periodId: string;
}

export type PromotionDecodeResult =
  | { readonly kind: 'ok'; readonly data: CarrierStatementPromotion }
  | { readonly kind: 'identity-mismatch' }
  | { readonly kind: 'off-contract' };

/** Calendar YYYY-MM-DD validated by UTC round-trip so impossible dates (e.g. 2026-02-30) fail. */
function isCalendarDate(value: unknown): value is string {
  const m = typeof value === 'string' ? DATE_RE.exec(value) : null;
  if (!m) return false;
  const year = Number(m[1]);
  const month = Number(m[2]) - 1;
  const day = Number(m[3]);
  const probe = new Date(0);
  probe.setUTCFullYear(year, month, day);
  return (
    probe.getUTCFullYear() === year && probe.getUTCMonth() === month && probe.getUTCDate() === day
  );
}

function decodePeriodForAccount(value: unknown, accountIdLower: string): SettlementPeriod | null {
  if (!isObject(value) || !closed(value, PERIOD_KEYS)) return null;
  const open = value.status === 'OPEN';
  if (!open && value.status !== 'CLOSED') return null;
  if (
    !isUuid(value.id) ||
    !isUuid(value.carrier_account_id) ||
    (value.carrier_account_id as string).toLowerCase() !== accountIdLower
  ) {
    return null;
  }
  if (!isCalendarDate(value.period_start) || !isCalendarDate(value.period_end)) return null;
  if (value.period_end < value.period_start) return null;
  const closeValid = open
    ? value.closed_at === null && value.closed_by === null
    : isTime(value.closed_at) && isUuid(value.closed_by);
  if (!closeValid || !isUuid(value.created_by) || !isTime(value.created_at)) return null;
  return value as unknown as SettlementPeriod;
}

/**
 * FEAT-IMP-04 Slice B3 (D40): strict closed SettlementPeriodListResponse decoder bound to the
 * statement's carrier account and exact requested page/page_size.
 */
export function decodeAccountPeriodsResponse(
  body: unknown,
  expected: ExpectedPeriodPage
): SettlementPeriod[] | null {
  if (!isObject(body) || !closed(body, ['data', 'meta'])) return null;
  if (!isObject(body.meta) || !closed(body.meta, PERIOD_META_KEYS)) return null;
  if (typeof body.meta.correlation_id !== 'string' || body.meta.correlation_id.trim() === '') {
    return null;
  }
  if (body.meta.page !== expected.page || body.meta.page_size !== expected.pageSize) return null;
  if (!Array.isArray(body.data) || body.data.length > expected.pageSize) return null;
  const accountLower = expected.carrierAccountId.toLowerCase();
  const decoded: SettlementPeriod[] = [];
  for (const item of body.data) {
    const period = decodePeriodForAccount(item, accountLower);
    if (!period) return null;
    decoded.push(period);
  }
  return decoded;
}

function decodePromotedBatch(value: unknown): CarrierStatementPromotedBatch | null {
  if (!isObject(value) || !closed(value, PROMOTED_BATCH_KEYS)) return null;
  if (!isUuid(value.settlement_batch_id)) return null;
  if (
    typeof value.external_batch_ref !== 'string' ||
    value.external_batch_ref.length < 1 ||
    value.external_batch_ref.length > 64
  ) {
    return null;
  }
  if (!isInt(value.line_count, 1) || !isInt(value.carrier_reported_amount_vnd, 0)) return null;
  if (!oneOf(value.outcome, ['CREATED', 'SUPERSEDED'])) return null;
  const created = value.outcome === 'CREATED';
  const supersededOk = created
    ? value.superseded_import_id === null
    : isUuid(value.superseded_import_id);
  if (!supersededOk) return null;
  return value as unknown as CarrierStatementPromotedBatch;
}

function decodePromotionPayload(v: Json): CarrierStatementPromotion | null {
  if (!closed(v, PROMOTION_KEYS)) return null;
  if (!isUuid(v.import_id) || !isInt(v.revision, 1) || !isUuid(v.period_id)) return null;
  if (v.raw_source_file_id !== null && !isUuid(v.raw_source_file_id)) return null;
  if (!isUuid(v.promoted_by) || !isTime(v.promoted_at)) return null;
  if (!Array.isArray(v.batches) || v.batches.length === 0) return null;
  const batches: CarrierStatementPromotedBatch[] = [];
  for (const raw of v.batches) {
    const b = decodePromotedBatch(raw);
    if (!b) return null;
    batches.push(b);
  }
  return {
    import_id: v.import_id as string,
    revision: v.revision,
    period_id: v.period_id as string,
    raw_source_file_id: v.raw_source_file_id as string | null,
    promoted_by: v.promoted_by as string,
    promoted_at: v.promoted_at as string,
    batches,
  };
}

/**
 * FEAT-IMP-04 Slice B3 (D42): strict closed CarrierStatementPromotionResponse decoder.
 * Fails closed on any off-contract field and distinguishes wrong response identity
 * (`import_id`, `revision`, or `period_id` differing from the request).
 */
export function decodePromotionResponse(
  body: unknown,
  expected: ExpectedPromotionIdentity
): PromotionDecodeResult {
  if (!isObject(body) || !closed(body, ['data', 'meta']) || !isObject(body.meta)) {
    return { kind: 'off-contract' };
  }
  if (!isObject(body.data)) return { kind: 'off-contract' };
  const data = decodePromotionPayload(body.data);
  if (!data) return { kind: 'off-contract' };
  const sameImport = data.import_id.toLowerCase() === expected.importId.toLowerCase();
  const sameRevision = data.revision === expected.revision;
  const samePeriod = data.period_id.toLowerCase() === expected.periodId.toLowerCase();
  if (!sameImport || !sameRevision || !samePeriod) {
    return { kind: 'identity-mismatch' };
  }
  return { kind: 'ok', data };
}

export interface StatementNetSummary {
  readonly totalCodVnd: bigint;
  readonly totalFeeVnd: bigint;
  readonly totalNetVnd: bigint;
  readonly negativeBatchRefs: readonly string[];
}

/** Exact BigInt integer VND preview for confirmation; never uses floating-point arithmetic. */
export function summarizeStatementNetVnd(
  batches: readonly Pick<
    CarrierStatementImport['batches'][number],
    'batch_ref' | 'cod_total_vnd' | 'fee_total_vnd'
  >[]
): StatementNetSummary {
  let totalCodVnd = 0n;
  let totalFeeVnd = 0n;
  const negativeBatchRefs: string[] = [];
  for (const batch of batches) {
    const cod = BigInt(batch.cod_total_vnd);
    const fee = BigInt(batch.fee_total_vnd);
    totalCodVnd += cod;
    totalFeeVnd += fee;
    if (cod < fee) negativeBatchRefs.push(batch.batch_ref);
  }
  return {
    totalCodVnd,
    totalFeeVnd,
    totalNetVnd: totalCodVnd - totalFeeVnd,
    negativeBatchRefs,
  };
}

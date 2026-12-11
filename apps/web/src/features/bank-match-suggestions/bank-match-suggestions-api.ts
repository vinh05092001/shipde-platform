import { sessionFetch as fetch } from '@/lib/session-transport';
import type { components } from '@shipde/contracts';
import { closed, isObject, isUuid } from '@/features/cod-ledger/cod-ledger-api';
import { capabilityOffOf, type CapabilityOff } from '@/features/shop-entitlements/capability-off';

export type BankMatchSuggestionCandidate = components['schemas']['BankMatchSuggestionCandidate'];
export type BankMatchSuggestionLine = components['schemas']['BankMatchSuggestionLine'];
export type BankMatchSuggestionList = components['schemas']['BankMatchSuggestionList'];
export type BankMatchSuggestionDecisionRequest =
  components['schemas']['BankMatchSuggestionDecisionRequest'];
export type BankMatchSuggestionDecision = components['schemas']['BankMatchSuggestionDecision'];

export type RejectReasonCode = NonNullable<BankMatchSuggestionDecisionRequest['reason_code']>;

export type BankMatchSuggestionApiResult<T> =
  | { ok: true; data: T; correlationId: string | null }
  | { ok: false; kind: 'unauthorized'; correlationId: string | null }
  | { ok: false; kind: 'forbidden'; code: string | null; correlationId: string | null }
  /** FEAT-ADM-06: 403 CAPABILITY_DISABLED, the platform switched the capability off (not a role 403). */
  | { ok: false; kind: 'capability_off'; capability: CapabilityOff; correlationId: string | null }
  | { ok: false; kind: 'not_found'; correlationId: string | null }
  | {
      ok: false;
      kind: 'validation' | 'conflict' | 'too_large' | 'server' | 'network' | 'unknown_outcome';
      code: string | null;
      correlationId: string | null;
      retryable: boolean;
    };

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';

const CARRIERS = ['GHN', 'GHTK', 'VIETTEL_POST', 'JT'] as const;
const COUNTERPARTIES = ['MATCH', 'NO_MATCH', 'UNKNOWN'] as const;
const CONFIDENCES = ['HIGH', 'MEDIUM'] as const;
export const REJECT_REASON_CODES: readonly RejectReasonCode[] = [
  'WRONG_BATCH',
  'WRONG_PAYER',
  'NOT_A_SETTLEMENT',
  'OTHER',
];

const isUuidString = (v: unknown): v is string => typeof v === 'string' && isUuid(v);
const isNonNegInt = (v: unknown): v is number =>
  typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
const isPosInt = (v: unknown): v is number =>
  typeof v === 'number' && Number.isSafeInteger(v) && v >= 1;
const isIsoDateTime = (v: unknown): v is string =>
  typeof v === 'string' && v.length >= 20 && !Number.isNaN(Date.parse(v));
const isDateOnly = (v: unknown): v is string =>
  typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v);
const nonEmpty = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0;

function isCarrier(v: unknown): v is BankMatchSuggestionCandidate['carrier_code'] {
  return typeof v === 'string' && (CARRIERS as readonly string[]).includes(v);
}

function isCounterparty(v: unknown): v is BankMatchSuggestionCandidate['counterparty'] {
  return typeof v === 'string' && (COUNTERPARTIES as readonly string[]).includes(v);
}

function isConfidence(v: unknown): v is BankMatchSuggestionCandidate['confidence'] {
  return typeof v === 'string' && (CONFIDENCES as readonly string[]).includes(v);
}

function isRejectReason(v: unknown): v is RejectReasonCode {
  return typeof v === 'string' && (REJECT_REASON_CODES as readonly string[]).includes(v);
}

export function buildDecisionPayload(input: {
  transactionId: string;
  carrierAccountId: string;
  batchRef: string;
  decision: 'CONFIRM' | 'REJECT';
  reasonCode?: RejectReasonCode;
}): BankMatchSuggestionDecisionRequest | { error: string } {
  if (!input.transactionId.trim()) return { error: 'Thiếu mã giao dịch ngân hàng.' };
  if (!isUuidString(input.carrierAccountId)) {
    return { error: 'Mã tài khoản hãng vận chuyển không đúng định dạng.' };
  }
  if (!input.batchRef.trim()) return { error: 'Thiếu mã bảng kê đối soát của hãng.' };
  if (input.decision === 'CONFIRM') {
    if (input.reasonCode !== undefined) {
      return { error: 'Xác nhận ghép gợi ý không được kèm lý do từ chối (D11).' };
    }
    return {
      transaction_id: input.transactionId,
      carrier_account_id: input.carrierAccountId,
      batch_ref: input.batchRef,
      decision: 'CONFIRM',
    };
  }
  if (!input.reasonCode || !isRejectReason(input.reasonCode)) {
    return { error: 'Từ chối gợi ý bắt buộc chọn một mã lý do hợp lệ (D11).' };
  }
  return {
    transaction_id: input.transactionId,
    carrier_account_id: input.carrierAccountId,
    batch_ref: input.batchRef,
    decision: 'REJECT',
    reason_code: input.reasonCode,
  };
}

export function decodeCandidate(raw: unknown): BankMatchSuggestionCandidate {
  if (
    !isObject(raw) ||
    !closed(raw, [
      'carrier_account_id',
      'carrier_code',
      'carrier_statement_import_id',
      'batch_ref',
      'batch_date',
      'days_after_batch',
      'counterparty',
      'confidence',
    ]) ||
    !isUuidString(raw.carrier_account_id) ||
    !isCarrier(raw.carrier_code) ||
    !isUuidString(raw.carrier_statement_import_id) ||
    !nonEmpty(raw.batch_ref) ||
    !isDateOnly(raw.batch_date) ||
    !isNonNegInt(raw.days_after_batch) ||
    !isCounterparty(raw.counterparty) ||
    !isConfidence(raw.confidence)
  ) {
    throw new Error('invalid bank match suggestion candidate');
  }
  return {
    carrier_account_id: raw.carrier_account_id,
    carrier_code: raw.carrier_code,
    carrier_statement_import_id: raw.carrier_statement_import_id,
    batch_ref: raw.batch_ref,
    batch_date: raw.batch_date,
    days_after_batch: raw.days_after_batch,
    counterparty: raw.counterparty,
    confidence: raw.confidence,
  };
}

export function decodeSuggestionLine(raw: unknown): BankMatchSuggestionLine {
  if (
    !isObject(raw) ||
    !closed(raw, [
      'row_number',
      'transaction_id',
      'posted_at',
      'amount_vnd',
      'counterparty_name_masked',
      'candidates',
      'candidates_truncated',
    ]) ||
    !isPosInt(raw.row_number) ||
    !nonEmpty(raw.transaction_id) ||
    !isIsoDateTime(raw.posted_at) ||
    !isPosInt(raw.amount_vnd) ||
    (raw.counterparty_name_masked !== null && typeof raw.counterparty_name_masked !== 'string') ||
    !Array.isArray(raw.candidates) ||
    typeof raw.candidates_truncated !== 'boolean'
  ) {
    throw new Error('invalid bank match suggestion line');
  }
  return {
    row_number: raw.row_number,
    transaction_id: raw.transaction_id,
    posted_at: raw.posted_at,
    amount_vnd: raw.amount_vnd,
    counterparty_name_masked: raw.counterparty_name_masked,
    candidates: raw.candidates.map(decodeCandidate),
    candidates_truncated: raw.candidates_truncated,
  };
}

export function decodeSuggestionList(raw: unknown): BankMatchSuggestionList {
  if (
    !isObject(raw) ||
    !closed(raw, [
      'import_id',
      'requires_confirmation',
      'eligible_line_count',
      'suggested_line_count',
      'lines',
      'lines_truncated',
    ]) ||
    !isUuidString(raw.import_id) ||
    raw.requires_confirmation !== true ||
    !isNonNegInt(raw.eligible_line_count) ||
    !isNonNegInt(raw.suggested_line_count) ||
    !Array.isArray(raw.lines) ||
    typeof raw.lines_truncated !== 'boolean'
  ) {
    throw new Error('invalid bank match suggestion list');
  }
  return {
    import_id: raw.import_id,
    requires_confirmation: true,
    eligible_line_count: raw.eligible_line_count,
    suggested_line_count: raw.suggested_line_count,
    lines: raw.lines.map(decodeSuggestionLine),
    lines_truncated: raw.lines_truncated,
  };
}

export function decodeSuggestionDecision(raw: unknown): BankMatchSuggestionDecision {
  if (
    !isObject(raw) ||
    !closed(raw, [
      'decision',
      'replayed',
      'bank_line_id',
      'transaction_id',
      'carrier_account_id',
      'carrier_statement_import_id',
      'batch_ref',
      'match_id',
      'rejection_id',
      'reason_code',
      'decided_by',
      'decided_at',
    ]) ||
    (raw.decision !== 'CONFIRM' && raw.decision !== 'REJECT') ||
    typeof raw.replayed !== 'boolean' ||
    !isUuidString(raw.bank_line_id) ||
    !nonEmpty(raw.transaction_id) ||
    !isUuidString(raw.carrier_account_id) ||
    !isUuidString(raw.carrier_statement_import_id) ||
    !nonEmpty(raw.batch_ref) ||
    !isUuidString(raw.decided_by) ||
    !isIsoDateTime(raw.decided_at)
  ) {
    throw new Error('invalid bank match suggestion decision');
  }

  if (raw.decision === 'CONFIRM') {
    if (!isUuidString(raw.match_id) || raw.rejection_id !== null || raw.reason_code !== null) {
      throw new Error('CONFIRM decision must carry match_id and null rejection fields');
    }
    return {
      decision: 'CONFIRM',
      replayed: raw.replayed,
      bank_line_id: raw.bank_line_id,
      transaction_id: raw.transaction_id,
      carrier_account_id: raw.carrier_account_id,
      carrier_statement_import_id: raw.carrier_statement_import_id,
      batch_ref: raw.batch_ref,
      match_id: raw.match_id,
      rejection_id: null,
      reason_code: null,
      decided_by: raw.decided_by,
      decided_at: raw.decided_at,
    };
  }

  if (
    raw.match_id !== null ||
    !isUuidString(raw.rejection_id) ||
    !isRejectReason(raw.reason_code)
  ) {
    throw new Error('REJECT decision must carry rejection_id and reason_code with null match_id');
  }
  return {
    decision: 'REJECT',
    replayed: raw.replayed,
    bank_line_id: raw.bank_line_id,
    transaction_id: raw.transaction_id,
    carrier_account_id: raw.carrier_account_id,
    carrier_statement_import_id: raw.carrier_statement_import_id,
    batch_ref: raw.batch_ref,
    match_id: null,
    rejection_id: raw.rejection_id,
    reason_code: raw.reason_code,
    decided_by: raw.decided_by,
    decided_at: raw.decided_at,
  };
}

async function parseResponse<T>(
  response: Response,
  decodeData: (raw: unknown) => T
): Promise<BankMatchSuggestionApiResult<T>> {
  let body: unknown = null;
  try {
    body = await response.json();
  } catch {
    return { ok: false, kind: 'server', code: null, correlationId: null, retryable: true };
  }

  if (response.ok) {
    if (
      !isObject(body) ||
      !closed(body, ['data', 'meta']) ||
      !isObject(body.meta) ||
      !closed(body.meta, ['correlation_id']) ||
      typeof body.meta.correlation_id !== 'string'
    ) {
      return { ok: false, kind: 'server', code: null, correlationId: null, retryable: false };
    }
    const cid = body.meta.correlation_id.length > 0 ? body.meta.correlation_id : null;
    try {
      return { ok: true, data: decodeData(body.data), correlationId: cid };
    } catch {
      return { ok: false, kind: 'server', code: null, correlationId: cid, retryable: false };
    }
  }

  const meta = isObject(body) && isObject(body.meta) ? body.meta : null;
  const err = isObject(body) && isObject(body.error) ? body.error : null;
  const correlationId =
    meta && typeof meta.correlation_id === 'string' && meta.correlation_id.length > 0
      ? meta.correlation_id
      : null;
  const code = err && typeof err.code === 'string' ? err.code : null;
  const retryable = Boolean(err && err.retryable === true);

  if (response.status === 401) return { ok: false, kind: 'unauthorized', correlationId };
  if (response.status === 403) {
    const capability = capabilityOffOf(body);
    return capability
      ? { ok: false, kind: 'capability_off', capability, correlationId }
      : { ok: false, kind: 'forbidden', code, correlationId };
  }
  if (response.status === 404) return { ok: false, kind: 'not_found', correlationId };
  if (response.status === 409) {
    return { ok: false, kind: 'conflict', code, correlationId, retryable };
  }
  if (response.status === 413) {
    return { ok: false, kind: 'too_large', code, correlationId, retryable: false };
  }
  if (response.status === 400) {
    return { ok: false, kind: 'validation', code, correlationId, retryable: false };
  }
  return {
    ok: false,
    kind: 'server',
    code,
    correlationId,
    retryable: response.status >= 500 || retryable,
  };
}

export async function listBankMatchSuggestions(
  token: string,
  importId: string,
  signal?: AbortSignal
): Promise<BankMatchSuggestionApiResult<BankMatchSuggestionList>> {
  const url = `${API_BASE}/api/v1/bank-statements/imports/${encodeURIComponent(importId)}/match-suggestions`;
  try {
    const response = await fetch(url, {
      method: 'GET',
      headers: { Authorization: `Bearer ${token}` },
      cache: 'no-store',
      signal,
    });
    return await parseResponse(response, (raw) => {
      const data = decodeSuggestionList(raw);
      if (data.import_id !== importId.toLowerCase()) {
        throw new Error('bank match suggestions belong to a different import');
      }
      return data;
    });
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') throw error;
    return { ok: false, kind: 'network', code: null, correlationId: null, retryable: true };
  }
}

export async function decideBankMatchSuggestion(
  token: string,
  importId: string,
  input: BankMatchSuggestionDecisionRequest,
  expectedCarrierImportId: string,
  signal?: AbortSignal
): Promise<BankMatchSuggestionApiResult<BankMatchSuggestionDecision>> {
  const url = `${API_BASE}/api/v1/bank-statements/imports/${encodeURIComponent(importId)}/match-suggestions/decisions`;
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(input),
      cache: 'no-store',
      signal,
    });
    const result = await parseResponse(response, (raw) => {
      const data = decodeSuggestionDecision(raw);
      if (
        data.transaction_id !== input.transaction_id ||
        data.carrier_account_id !== input.carrier_account_id ||
        data.carrier_statement_import_id !== expectedCarrierImportId ||
        data.batch_ref !== input.batch_ref ||
        data.decision !== input.decision ||
        data.reason_code !== (input.reason_code ?? null)
      ) {
        throw new Error('bank match acknowledgement belongs to a different decision');
      }
      return data;
    });
    if (!result.ok && (response.ok || response.status >= 500)) {
      return { ...result, kind: 'unknown_outcome', code: null, retryable: false };
    }
    return result;
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') throw error;
    return {
      ok: false,
      kind: 'unknown_outcome',
      code: null,
      correlationId: null,
      retryable: false,
    };
  }
}

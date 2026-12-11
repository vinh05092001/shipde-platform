import { sessionFetch as fetch } from '@/lib/session-transport';
import type { components } from '@shipde/contracts';
import { closed, isObject, isUuid } from '@/features/cod-ledger/cod-ledger-api';
import { capabilityOffOf, type CapabilityOff } from '@/features/shop-entitlements/capability-off';

export type BankExactMatchBatch = components['schemas']['BankExactMatchBatch'];
export type BankExactMatchOutcome = components['schemas']['BankExactMatchOutcome'];
export type BankExactMatchRun = components['schemas']['BankExactMatchRun'];
export type BankReferenceMatchLink = components['schemas']['BankReferenceMatchLink'];
export type BankReferenceMatchList = components['schemas']['BankReferenceMatchList'];
export type BankReferenceUnlinkRequest = components['schemas']['BankReferenceUnlinkRequest'];
export type BankReferenceUnlink = components['schemas']['BankReferenceUnlink'];
export type BankUnlinkReasonCode = BankReferenceUnlinkRequest['reason_code'];

export const UNLINK_REASON_CODES: readonly BankUnlinkReasonCode[] = [
  'WRONG_BATCH',
  'WRONG_REFERENCE',
  'DUPLICATE',
  'OTHER',
] as const;

export type BankMatchApiResult<T> =
  | { ok: true; data: T; correlationId: string | null }
  | { ok: false; kind: 'unauthorized'; correlationId: string | null }
  | { ok: false; kind: 'forbidden'; correlationId: string | null }
  /** FEAT-ADM-06: 403 CAPABILITY_DISABLED, the platform switched the capability off (not a role 403). */
  | { ok: false; kind: 'capability_off'; capability: CapabilityOff; correlationId: string | null }
  | { ok: false; kind: 'not_found'; correlationId: string | null }
  | {
      ok: false;
      kind: 'conflict' | 'validation' | 'server' | 'network';
      code: string | null;
      correlationId: string | null;
      retryable: boolean;
    };

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';
const OUTCOMES = new Set<string>([
  'MATCHED',
  'ALREADY_MATCHED',
  'UNLINKED',
  'AMBIGUOUS',
  'NO_MATCH',
]);
const MATCH_KINDS = new Set<string>(['EXACT_REFERENCE', 'SUGGESTED']);
const REASON_SET = new Set<string>(UNLINK_REASON_CODES);

const isUuidString = (v: unknown): v is string => typeof v === 'string' && isUuid(v);
const isPosInt = (v: unknown): v is number =>
  typeof v === 'number' && Number.isSafeInteger(v) && v >= 1;
const isNonNegInt = (v: unknown): v is number =>
  typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
const nonEmpty = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0;
const isIsoDateTime = (v: unknown): v is string =>
  typeof v === 'string' && v.length >= 20 && !Number.isNaN(Date.parse(v));

function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

export function validateUuidInput(raw: string, label: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return `Vui lòng chọn hoặc nhập ${label}.`;
  if (!isUuid(trimmed)) return `Vui lòng kiểm tra lại ${label}.`;
  return null;
}

export function validateBatchRef(raw: string): string | null {
  if (raw.length < 1 || raw.length > 64 || hasControlChar(raw)) {
    return 'Mã đợt đối soát phải dài 1–64 ký tự và không chứa ký tự điều khiển.';
  }
  return null;
}

export function buildUnlinkInput(
  reasonCode: string,
  rawNote: string
): { ok: true; value: BankReferenceUnlinkRequest } | { ok: false; message: string } {
  if (!REASON_SET.has(reasonCode)) {
    return { ok: false, message: 'Vui lòng chọn mã lý do hủy liên kết hợp lệ.' };
  }
  const normalized = rawNote.normalize('NFC').trim();
  const cpLen = Array.from(normalized).length;
  if (cpLen < 1 || cpLen > 500 || hasControlChar(normalized)) {
    return {
      ok: false,
      message: 'Ghi chú hủy liên kết bắt buộc dài 1–500 ký tự và không chứa ký tự điều khiển.',
    };
  }
  return {
    ok: true,
    value: {
      reason_code: reasonCode as BankUnlinkReasonCode,
      note: normalized,
    },
  };
}

function decodeBatch(raw: unknown): BankExactMatchBatch {
  if (
    !isObject(raw) ||
    !closed(raw, ['carrier_account_id', 'carrier_statement_import_id', 'batch_ref']) ||
    !isUuidString(raw.carrier_account_id) ||
    !isUuidString(raw.carrier_statement_import_id) ||
    !nonEmpty(raw.batch_ref)
  ) {
    throw new Error('invalid exact match batch');
  }
  return {
    carrier_account_id: raw.carrier_account_id,
    carrier_statement_import_id: raw.carrier_statement_import_id,
    batch_ref: raw.batch_ref,
  };
}

function decodeOutcome(raw: unknown): BankExactMatchOutcome {
  if (
    !isObject(raw) ||
    !closed(raw, ['row_number', 'transaction_id', 'outcome', 'batch']) ||
    !isPosInt(raw.row_number) ||
    !nonEmpty(raw.transaction_id) ||
    typeof raw.outcome !== 'string' ||
    !OUTCOMES.has(raw.outcome)
  ) {
    throw new Error('invalid exact match outcome');
  }
  // D11: only MATCHED carries batch; every other outcome has batch === null
  if (raw.outcome === 'MATCHED' && raw.batch === null) {
    throw new Error('MATCHED outcome missing batch');
  }
  if (raw.outcome !== 'MATCHED' && raw.batch !== null) {
    throw new Error('non-MATCHED outcome cannot carry batch');
  }
  return {
    row_number: raw.row_number,
    transaction_id: raw.transaction_id,
    outcome: raw.outcome as BankExactMatchOutcome['outcome'],
    batch: raw.batch === null ? null : decodeBatch(raw.batch),
  };
}

export function decodeBankExactMatchRun(raw: unknown): BankExactMatchRun {
  if (
    !isObject(raw) ||
    !closed(raw, [
      'import_id',
      'match_kind',
      'eligible_count',
      'matched_count',
      'already_matched_count',
      'unlinked_count',
      'ambiguous_count',
      'no_match_count',
      'outcomes',
      'outcomes_truncated',
    ]) ||
    !isUuidString(raw.import_id) ||
    raw.match_kind !== 'EXACT_REFERENCE' ||
    !isNonNegInt(raw.eligible_count) ||
    !isNonNegInt(raw.matched_count) ||
    !isNonNegInt(raw.already_matched_count) ||
    !isNonNegInt(raw.unlinked_count) ||
    !isNonNegInt(raw.ambiguous_count) ||
    !isNonNegInt(raw.no_match_count) ||
    !Array.isArray(raw.outcomes) ||
    typeof raw.outcomes_truncated !== 'boolean'
  ) {
    throw new Error('invalid exact match run');
  }
  const sum =
    raw.matched_count +
    raw.already_matched_count +
    raw.unlinked_count +
    raw.ambiguous_count +
    raw.no_match_count;
  if (sum !== raw.eligible_count) {
    throw new Error('inconsistent exact match counts');
  }
  return {
    import_id: raw.import_id,
    match_kind: 'EXACT_REFERENCE',
    eligible_count: raw.eligible_count,
    matched_count: raw.matched_count,
    already_matched_count: raw.already_matched_count,
    unlinked_count: raw.unlinked_count,
    ambiguous_count: raw.ambiguous_count,
    no_match_count: raw.no_match_count,
    outcomes: raw.outcomes.map(decodeOutcome),
    outcomes_truncated: raw.outcomes_truncated,
  };
}

export function decodeBankReferenceMatchLink(raw: unknown): BankReferenceMatchLink {
  if (
    !isObject(raw) ||
    !closed(raw, [
      'id',
      'bank_line_id',
      'import_id',
      'row_number',
      'transaction_id',
      'carrier_account_id',
      'carrier_statement_import_id',
      'batch_ref',
      'match_kind',
      'matched_by',
      'created_at',
    ]) ||
    !isUuidString(raw.id) ||
    !isUuidString(raw.bank_line_id) ||
    !isUuidString(raw.import_id) ||
    !isPosInt(raw.row_number) ||
    !nonEmpty(raw.transaction_id) ||
    !isUuidString(raw.carrier_account_id) ||
    !isUuidString(raw.carrier_statement_import_id) ||
    !nonEmpty(raw.batch_ref) ||
    typeof raw.match_kind !== 'string' ||
    !MATCH_KINDS.has(raw.match_kind) ||
    !isUuidString(raw.matched_by) ||
    !isIsoDateTime(raw.created_at)
  ) {
    throw new Error('invalid bank reference match link');
  }
  return {
    id: raw.id,
    bank_line_id: raw.bank_line_id,
    import_id: raw.import_id,
    row_number: raw.row_number,
    transaction_id: raw.transaction_id,
    carrier_account_id: raw.carrier_account_id,
    carrier_statement_import_id: raw.carrier_statement_import_id,
    batch_ref: raw.batch_ref,
    match_kind: raw.match_kind as BankReferenceMatchLink['match_kind'],
    matched_by: raw.matched_by,
    created_at: raw.created_at,
  };
}

export function decodeBankReferenceUnlink(raw: unknown): BankReferenceUnlink {
  if (
    !isObject(raw) ||
    !closed(raw, [
      'match_id',
      'bank_line_id',
      'transaction_id',
      'carrier_account_id',
      'carrier_statement_import_id',
      'batch_ref',
      'match_kind',
      'matched_by',
      'matched_at',
      'unlinked_by',
      'unlinked_at',
      'reason_code',
      'note',
    ]) ||
    !isUuidString(raw.match_id) ||
    !isUuidString(raw.bank_line_id) ||
    !nonEmpty(raw.transaction_id) ||
    !isUuidString(raw.carrier_account_id) ||
    !isUuidString(raw.carrier_statement_import_id) ||
    !nonEmpty(raw.batch_ref) ||
    typeof raw.match_kind !== 'string' ||
    !MATCH_KINDS.has(raw.match_kind) ||
    !isUuidString(raw.matched_by) ||
    !isIsoDateTime(raw.matched_at) ||
    !isUuidString(raw.unlinked_by) ||
    !isIsoDateTime(raw.unlinked_at) ||
    typeof raw.reason_code !== 'string' ||
    !REASON_SET.has(raw.reason_code) ||
    !nonEmpty(raw.note)
  ) {
    throw new Error('invalid bank reference unlink');
  }
  return {
    match_id: raw.match_id,
    bank_line_id: raw.bank_line_id,
    transaction_id: raw.transaction_id,
    carrier_account_id: raw.carrier_account_id,
    carrier_statement_import_id: raw.carrier_statement_import_id,
    batch_ref: raw.batch_ref,
    match_kind: raw.match_kind as BankReferenceUnlink['match_kind'],
    matched_by: raw.matched_by,
    matched_at: raw.matched_at,
    unlinked_by: raw.unlinked_by,
    unlinked_at: raw.unlinked_at,
    reason_code: raw.reason_code as BankUnlinkReasonCode,
    note: raw.note,
  };
}

async function parseEnvelope<T>(
  response: Response,
  decodeData: (raw: unknown) => T
): Promise<BankMatchApiResult<T>> {
  let body: unknown = null;
  try {
    body = await response.json();
  } catch {
    return { ok: false, kind: 'server', code: null, correlationId: null, retryable: true };
  }

  if (response.ok) {
    if (!isObject(body) || !closed(body, ['data', 'meta']) || !isObject(body.meta)) {
      return { ok: false, kind: 'server', code: null, correlationId: null, retryable: false };
    }
    const cid =
      typeof body.meta.correlation_id === 'string' && body.meta.correlation_id.length > 0
        ? body.meta.correlation_id
        : null;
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
      : { ok: false, kind: 'forbidden', correlationId };
  }
  if (response.status === 404) return { ok: false, kind: 'not_found', correlationId };
  if (response.status === 409)
    return { ok: false, kind: 'conflict', code, correlationId, retryable };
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

/** Body-free POST per FEAT-BNK-01 D10: omits Content-Type and body. */
export async function runBankExactMatch(
  token: string,
  importId: string,
  signal?: AbortSignal
): Promise<BankMatchApiResult<BankExactMatchRun>> {
  const url = `${API_BASE}/api/v1/bank-statements/imports/${encodeURIComponent(importId.trim())}/exact-matches`;
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      cache: 'no-store',
      signal,
    });
    return await parseEnvelope(response, decodeBankExactMatchRun);
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') throw error;
    return { ok: false, kind: 'network', code: null, correlationId: null, retryable: true };
  }
}

export async function listBankReferenceMatches(
  token: string,
  selector:
    | { mode: 'import'; importId: string }
    | { mode: 'batch'; carrierAccountId: string; batchRef: string },
  signal?: AbortSignal
): Promise<BankMatchApiResult<BankReferenceMatchList>> {
  const params = new URLSearchParams();
  if (selector.mode === 'import') {
    params.set('import_id', selector.importId.trim());
  } else {
    params.set('carrier_account_id', selector.carrierAccountId.trim());
    params.set('batch_ref', selector.batchRef);
  }
  const url = `${API_BASE}/api/v1/bank-reference-matches?${params.toString()}`;
  try {
    const response = await fetch(url, {
      method: 'GET',
      headers: { Authorization: `Bearer ${token}` },
      cache: 'no-store',
      signal,
    });
    return await parseEnvelope(response, (raw) => {
      if (
        !isObject(raw) ||
        !closed(raw, ['items', 'has_more']) ||
        !Array.isArray(raw.items) ||
        typeof raw.has_more !== 'boolean'
      ) {
        throw new Error('invalid reference match list');
      }
      return {
        items: raw.items.map(decodeBankReferenceMatchLink),
        has_more: raw.has_more,
      };
    });
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') throw error;
    return { ok: false, kind: 'network', code: null, correlationId: null, retryable: true };
  }
}

export async function unlinkBankReferenceMatch(
  token: string,
  matchId: string,
  input: BankReferenceUnlinkRequest,
  signal?: AbortSignal
): Promise<BankMatchApiResult<BankReferenceUnlink>> {
  const url = `${API_BASE}/api/v1/bank-reference-matches/${encodeURIComponent(matchId.trim())}/unlink`;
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
    return await parseEnvelope(response, decodeBankReferenceUnlink);
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') throw error;
    return { ok: false, kind: 'network', code: null, correlationId: null, retryable: true };
  }
}

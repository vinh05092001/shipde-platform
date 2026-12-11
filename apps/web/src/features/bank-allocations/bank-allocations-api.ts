import { sessionFetch as fetch } from '@/lib/session-transport';
import type {
  BankAllocation,
  BankAllocationBatchTotals,
  BankAllocationLineTotals,
  BankAllocationLink,
  BankAllocationList,
  BankAllocationReversal,
  BankAllocationReversalInput,
} from '@shipde/contracts';
import { storedSessionToken } from '@/features/branch-activity/api';
import {
  clientRequestId,
  closed,
  isObject,
  isUuid,
  isVnd,
} from '@/features/cod-ledger/cod-ledger-api';
import {
  capabilityOffMessage,
  capabilityOffOf,
  type CapabilityOff,
} from '@/features/shop-entitlements/capability-off';

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';

export const BANK_ALLOCATIONS_PATH = '/api/v1/bank-allocations';
export const reverseBankAllocationPath = (id: string) =>
  `/api/v1/bank-allocations/${encodeURIComponent(id)}/reverse`;

export const BATCH_REF_RE = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,63}$/;
const REVERSAL_REASONS = new Set<string>([
  'WRONG_BATCH',
  'WRONG_AMOUNT',
  'WRONG_LINE',
  'DUPLICATE',
  'OTHER',
]);

export interface BankLineAllocationInputView {
  bank_line_id: string;
  carrier_account_id: string;
  batch_ref: string;
  amount_vnd: number;
}

export type BankAllocationFailureKind =
  | 'session'
  | 'stale-session'
  | 'forbidden'
  /** FEAT-ADM-06: 403 CAPABILITY_DISABLED, the platform switched the capability off (not a role 403). */
  | 'capability-off'
  | 'not-found'
  | 'line-over-allocated'
  | 'batch-over-allocated'
  | 'allocation-exists'
  | 'idempotency-conflict'
  | 'allocation-reversed'
  | 'import-not-staged'
  | 'line-not-eligible'
  | 'conflict'
  | 'validation'
  | 'unavailable'
  | 'invalid';

export class BankAllocationError extends Error {
  readonly kind: BankAllocationFailureKind;
  readonly correlationId: string | null;
  /** Set only for `capability-off`. */
  readonly capability: CapabilityOff | null;

  constructor(
    kind: BankAllocationFailureKind,
    correlationId: string | null,
    capability: CapabilityOff | null = null
  ) {
    super(
      kind === 'capability-off'
        ? capabilityOffMessage(capability)
        : bankAllocationErrorMessage(kind)
    );
    this.name = 'BankAllocationError';
    this.kind = kind;
    this.correlationId = correlationId;
    this.capability = kind === 'capability-off' ? capability : null;
  }
}

export function bankAllocationErrorMessage(kind: BankAllocationFailureKind): string {
  switch (kind) {
    case 'session':
    case 'stale-session':
      return 'Phiên làm việc đã hết hiệu lực. Vui lòng đăng nhập lại.';
    case 'forbidden':
      return 'Vai trò của bạn chưa được cấp quyền phân bổ hoặc hoàn tác (cần quyền phê duyệt tài chính để hoàn tác).';
    case 'capability-off':
      return capabilityOffMessage(null);
    case 'not-found':
      return 'Không tìm thấy dòng sao kê, tài khoản hãng, đợt đối soát hoặc liên kết phân bổ trong phạm vi được cấp.';
    case 'line-over-allocated':
      return 'Số tiền phân bổ vượt quá số dư còn lại của giao dịch ngân hàng.';
    case 'batch-over-allocated':
      return 'Số tiền phân bổ vượt quá số tiền còn phải thu của đợt đối soát hãng vận chuyển.';
    case 'allocation-exists':
      return 'Cặp giao dịch ngân hàng và đợt đối soát này đã có liên kết với số tiền khác. Hãy hoàn tác trước khi phân bổ lại.';
    case 'idempotency-conflict':
      return 'Yêu cầu này không khớp với lần xác nhận trước. Hãy kiểm tra lại các khoản đã phân bổ.';
    case 'allocation-reversed':
      return 'Liên kết phân bổ này đã bị hoàn tác với lý do khác trước đó.';
    case 'import-not-staged':
      return 'Bản sao kê đang bị chặn. Hãy kiểm tra lỗi nhập sao kê trước khi phân bổ.';
    case 'line-not-eligible':
      return 'Chỉ có thể phân bổ giao dịch nhận tiền hợp lệ, không trùng lặp.';
    case 'conflict':
      return 'Có thao tác phân bổ đồng thời. Vui lòng tải lại số dư rồi thử lại.';
    case 'validation':
      return 'Dữ liệu đầu vào phân bổ hoặc lý do hoàn tác chưa hợp lệ.';
    case 'invalid':
      return 'Chưa đọc được dữ liệu phân bổ. Vui lòng tải lại.';
    default:
      return 'Hệ thống phân bổ sao kê ngân hàng tạm thời không phản hồi. Vui lòng thử lại sau.';
  }
}

function isUuidString(value: unknown): value is string {
  return typeof value === 'string' && isUuid(value);
}

function hasControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) return true;
  }
  return false;
}

export function buildBankAllocationInput(form: {
  bankLineId: string;
  carrierAccountId: string;
  batchRef: string;
  amountVnd: string;
}): { input: BankLineAllocationInputView } | { error: string } {
  const bankLineId = form.bankLineId.trim();
  if (!isUuid(bankLineId)) {
    return { error: 'Hãy nhập đúng mã dòng từ sao kê ngân hàng.' };
  }
  const carrierAccountId = form.carrierAccountId.trim();
  if (!isUuid(carrierAccountId)) {
    return { error: 'Hãy nhập đúng mã tài khoản hãng vận chuyển.' };
  }
  const batchRef = form.batchRef.trim();
  if (!BATCH_REF_RE.test(batchRef)) {
    return { error: 'Mã đợt đối soát dài 1–64 ký tự chữ/số và dấu . _ / -.' };
  }
  const rawAmt = form.amountVnd.trim();
  if (!/^\d+$/.test(rawAmt)) {
    return { error: 'Số tiền phân bổ phải là số nguyên dương VND (không nhập số thập phân).' };
  }
  const amount = Number(rawAmt);
  if (!Number.isSafeInteger(amount) || amount < 1) {
    return { error: 'Số tiền phân bổ phải từ 1 ₫ trở lên và nằm trong giới hạn cho phép.' };
  }
  return {
    input: {
      bank_line_id: bankLineId.toLowerCase(),
      carrier_account_id: carrierAccountId.toLowerCase(),
      batch_ref: batchRef,
      amount_vnd: amount,
    },
  };
}

export function buildReversalInput(
  reasonCode: string,
  note: string
): { input: BankAllocationReversalInput } | { error: string } {
  if (!REVERSAL_REASONS.has(reasonCode)) {
    return { error: 'Mã lý do hoàn tác không hợp lệ.' };
  }
  const normalized = note.normalize('NFC').trim();
  if (hasControlChars(normalized)) {
    return { error: 'Ghi chú hoàn tác không được chứa ký tự điều khiển.' };
  }
  const len = Array.from(normalized).length;
  if (len < 1 || len > 500) {
    return { error: 'Ghi chú hoàn tác bắt buộc nhập và tối đa 500 ký tự.' };
  }
  return {
    input: {
      reason_code: reasonCode as BankAllocationReversalInput['reason_code'],
      note: normalized,
    },
  };
}

function decodeLink(raw: unknown): BankAllocationLink {
  if (!isObject(raw)) throw new Error('invalid');
  if (
    !closed(raw, [
      'id',
      'bank_line_id',
      'carrier_account_id',
      'batch_ref',
      'carrier_statement_import_id',
      'amount_vnd',
      'allocated_by',
      'created_at',
    ])
  ) {
    throw new Error('invalid');
  }
  if (
    !isUuidString(raw.id) ||
    !isUuidString(raw.bank_line_id) ||
    !isUuidString(raw.carrier_account_id) ||
    typeof raw.batch_ref !== 'string' ||
    !isUuidString(raw.carrier_statement_import_id) ||
    !isVnd(raw.amount_vnd, 1) ||
    !isUuidString(raw.allocated_by) ||
    typeof raw.created_at !== 'string'
  ) {
    throw new Error('invalid');
  }
  return {
    id: raw.id,
    bank_line_id: raw.bank_line_id,
    carrier_account_id: raw.carrier_account_id,
    batch_ref: raw.batch_ref,
    carrier_statement_import_id: raw.carrier_statement_import_id,
    amount_vnd: raw.amount_vnd,
    allocated_by: raw.allocated_by,
    created_at: raw.created_at,
  };
}

function decodeLineTotals(raw: unknown): BankAllocationLineTotals {
  if (!isObject(raw)) throw new Error('invalid');
  if (
    !closed(raw, ['bank_line_id', 'transaction_id', 'amount_vnd', 'allocated_vnd', 'remaining_vnd'])
  ) {
    throw new Error('invalid');
  }
  if (
    !isUuidString(raw.bank_line_id) ||
    !(raw.transaction_id === null || typeof raw.transaction_id === 'string') ||
    !isVnd(raw.amount_vnd, 1) ||
    !isVnd(raw.allocated_vnd, 0) ||
    !isVnd(raw.remaining_vnd, 0)
  ) {
    throw new Error('invalid');
  }
  return {
    bank_line_id: raw.bank_line_id,
    transaction_id: raw.transaction_id,
    amount_vnd: raw.amount_vnd,
    allocated_vnd: raw.allocated_vnd,
    remaining_vnd: raw.remaining_vnd,
  };
}

function decodeBatchTotals(raw: unknown): BankAllocationBatchTotals {
  if (!isObject(raw)) throw new Error('invalid');
  if (
    !closed(raw, [
      'carrier_account_id',
      'batch_ref',
      'carrier_statement_import_id',
      'net_vnd',
      'allocated_vnd',
      'remaining_vnd',
      'over_allocated',
    ])
  ) {
    throw new Error('invalid');
  }
  if (
    !isUuidString(raw.carrier_account_id) ||
    typeof raw.batch_ref !== 'string' ||
    !isUuidString(raw.carrier_statement_import_id) ||
    !isVnd(raw.net_vnd) ||
    !isVnd(raw.allocated_vnd, 0) ||
    !isVnd(raw.remaining_vnd) ||
    typeof raw.over_allocated !== 'boolean'
  ) {
    throw new Error('invalid');
  }
  if (raw.over_allocated !== raw.remaining_vnd < 0) throw new Error('invalid');
  return {
    carrier_account_id: raw.carrier_account_id,
    batch_ref: raw.batch_ref,
    carrier_statement_import_id: raw.carrier_statement_import_id,
    net_vnd: raw.net_vnd,
    allocated_vnd: raw.allocated_vnd,
    remaining_vnd: raw.remaining_vnd,
    over_allocated: raw.over_allocated,
  };
}

export function decodeBankAllocationList(raw: unknown): BankAllocationList {
  if (!isObject(raw)) throw new Error('invalid');
  const pending = raw.pending_statement_import_id;
  const keys = ['items', 'has_more', 'line', 'batch'];
  if (Object.hasOwn(raw, 'pending_statement_import_id')) keys.push('pending_statement_import_id');
  if (!closed(raw, keys)) throw new Error('invalid');
  if (
    Object.hasOwn(raw, 'pending_statement_import_id') &&
    (!isUuidString(pending) || raw.line !== null)
  ) {
    throw new Error('invalid');
  }
  if (!Array.isArray(raw.items) || raw.items.length > 200 || typeof raw.has_more !== 'boolean') {
    throw new Error('invalid');
  }
  if ((raw.line === null) === (raw.batch === null)) {
    if (!isUuidString(pending) || raw.line !== null || raw.items.length !== 0 || raw.has_more) {
      throw new Error('invalid');
    }
  }
  return {
    items: raw.items.map(decodeLink),
    has_more: raw.has_more,
    line: raw.line === null ? null : decodeLineTotals(raw.line),
    batch: raw.batch === null ? null : decodeBatchTotals(raw.batch),
    ...(isUuidString(pending) && { pending_statement_import_id: pending }),
  };
}

export function decodeBankAllocation(raw: unknown): BankAllocation {
  if (!isObject(raw)) throw new Error('invalid');
  if (
    !closed(raw, [
      'id',
      'bank_line_id',
      'transaction_id',
      'carrier_account_id',
      'batch_ref',
      'carrier_statement_import_id',
      'amount_vnd',
      'allocated_by',
      'created_at',
      'line_amount_vnd',
      'line_allocated_vnd',
      'line_remaining_vnd',
      'batch_net_vnd',
      'batch_allocated_vnd',
      'batch_remaining_vnd',
    ])
  ) {
    throw new Error('invalid');
  }
  if (
    !isUuidString(raw.id) ||
    !isUuidString(raw.bank_line_id) ||
    typeof raw.transaction_id !== 'string' ||
    !isUuidString(raw.carrier_account_id) ||
    typeof raw.batch_ref !== 'string' ||
    !isUuidString(raw.carrier_statement_import_id) ||
    !isVnd(raw.amount_vnd, 1) ||
    !isUuidString(raw.allocated_by) ||
    typeof raw.created_at !== 'string' ||
    !isVnd(raw.line_amount_vnd, 1) ||
    !isVnd(raw.line_allocated_vnd, 0) ||
    !isVnd(raw.line_remaining_vnd, 0) ||
    !isVnd(raw.batch_net_vnd) ||
    !isVnd(raw.batch_allocated_vnd, 0) ||
    !isVnd(raw.batch_remaining_vnd)
  ) {
    throw new Error('invalid');
  }
  return {
    id: raw.id,
    bank_line_id: raw.bank_line_id,
    transaction_id: raw.transaction_id,
    carrier_account_id: raw.carrier_account_id,
    batch_ref: raw.batch_ref,
    carrier_statement_import_id: raw.carrier_statement_import_id,
    amount_vnd: raw.amount_vnd,
    allocated_by: raw.allocated_by,
    created_at: raw.created_at,
    line_amount_vnd: raw.line_amount_vnd,
    line_allocated_vnd: raw.line_allocated_vnd,
    line_remaining_vnd: raw.line_remaining_vnd,
    batch_net_vnd: raw.batch_net_vnd,
    batch_allocated_vnd: raw.batch_allocated_vnd,
    batch_remaining_vnd: raw.batch_remaining_vnd,
  };
}

export function decodeBankAllocationReversal(raw: unknown): BankAllocationReversal {
  if (!isObject(raw)) throw new Error('invalid');
  if (
    !closed(raw, [
      'allocation_id',
      'bank_line_id',
      'carrier_account_id',
      'batch_ref',
      'carrier_statement_import_id',
      'amount_vnd',
      'allocated_by',
      'allocated_at',
      'reversed_by',
      'reversed_at',
      'reason_code',
      'note',
    ])
  ) {
    throw new Error('invalid');
  }
  if (
    !isUuidString(raw.allocation_id) ||
    !isUuidString(raw.bank_line_id) ||
    !isUuidString(raw.carrier_account_id) ||
    typeof raw.batch_ref !== 'string' ||
    !isUuidString(raw.carrier_statement_import_id) ||
    !isVnd(raw.amount_vnd, 1) ||
    !isUuidString(raw.allocated_by) ||
    typeof raw.allocated_at !== 'string' ||
    !isUuidString(raw.reversed_by) ||
    typeof raw.reversed_at !== 'string' ||
    typeof raw.reason_code !== 'string' ||
    !REVERSAL_REASONS.has(raw.reason_code) ||
    typeof raw.note !== 'string'
  ) {
    throw new Error('invalid');
  }
  return {
    allocation_id: raw.allocation_id,
    bank_line_id: raw.bank_line_id,
    carrier_account_id: raw.carrier_account_id,
    batch_ref: raw.batch_ref,
    carrier_statement_import_id: raw.carrier_statement_import_id,
    amount_vnd: raw.amount_vnd,
    allocated_by: raw.allocated_by,
    allocated_at: raw.allocated_at,
    reversed_by: raw.reversed_by,
    reversed_at: raw.reversed_at,
    reason_code: raw.reason_code as BankAllocationReversal['reason_code'],
    note: raw.note,
  };
}

function readEnvelopeMeta(body: unknown): { correlationId: string | null; code: string | null } {
  if (!isObject(body)) return { correlationId: null, code: null };
  const correlationId =
    isObject(body.meta) && typeof body.meta.correlation_id === 'string'
      ? body.meta.correlation_id
      : null;
  const code = isObject(body.error) && typeof body.error.code === 'string' ? body.error.code : null;
  return { correlationId, code };
}

function classifyError(status: number, body: unknown, fallbackCid: string): BankAllocationError {
  const { correlationId, code } = readEnvelopeMeta(body);
  const cid = correlationId || fallbackCid;
  if (status === 401) {
    return new BankAllocationError(code === 'SESSION_INVALID' ? 'stale-session' : 'session', cid);
  }
  if (status === 403) {
    const capability = capabilityOffOf(body);
    return capability
      ? new BankAllocationError('capability-off', cid, capability)
      : new BankAllocationError('forbidden', cid);
  }
  if (status === 404) return new BankAllocationError('not-found', cid);
  if (status === 409) {
    if (code === 'LINE_OVER_ALLOCATED') return new BankAllocationError('line-over-allocated', cid);
    if (code === 'BATCH_OVER_ALLOCATED')
      return new BankAllocationError('batch-over-allocated', cid);
    if (code === 'ALLOCATION_EXISTS') return new BankAllocationError('allocation-exists', cid);
    if (code === 'IDEMPOTENCY_CONFLICT')
      return new BankAllocationError('idempotency-conflict', cid);
    if (code === 'ALLOCATION_REVERSED') return new BankAllocationError('allocation-reversed', cid);
    if (code === 'IMPORT_NOT_STAGED') return new BankAllocationError('import-not-staged', cid);
    if (code === 'LINE_NOT_ELIGIBLE') return new BankAllocationError('line-not-eligible', cid);
    return new BankAllocationError('conflict', cid);
  }
  if (status === 400 || status === 413) return new BankAllocationError('validation', cid);
  return new BankAllocationError('unavailable', cid);
}

export type BankAllocationSelector =
  | { mode: 'line'; bankLineId: string }
  | { mode: 'batch'; carrierAccountId: string; batchRef: string };

export async function fetchBankAllocations(
  selector: BankAllocationSelector,
  signal?: AbortSignal
): Promise<{ list: BankAllocationList; correlationId: string }> {
  const token = storedSessionToken();
  if (!token) throw new BankAllocationError('session', null);

  const params =
    selector.mode === 'line'
      ? new URLSearchParams({ bank_line_id: selector.bankLineId })
      : new URLSearchParams({
          carrier_account_id: selector.carrierAccountId,
          batch_ref: selector.batchRef,
        });

  const requestId = clientRequestId();
  let res: Response;
  try {
    res = await fetch(`${API_BASE}${BANK_ALLOCATIONS_PATH}?${params.toString()}`, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${token}`,
        'X-Correlation-Id': requestId,
      },
      cache: 'no-store',
      signal,
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') throw err;
    throw new BankAllocationError('unavailable', requestId);
  }

  let body: unknown = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }

  if (res.status !== 200) throw classifyError(res.status, body, requestId);

  if (!isObject(body)) throw new BankAllocationError('invalid', requestId);
  try {
    if (!closed(body, ['data', 'meta'])) throw new Error('invalid');
    if (!isObject(body.meta) || typeof body.meta.correlation_id !== 'string') {
      throw new Error('invalid');
    }
    if (!body.meta.correlation_id.trim()) throw new Error('invalid');
    return {
      list: decodeBankAllocationList(body.data),
      correlationId: body.meta.correlation_id,
    };
  } catch {
    throw new BankAllocationError('invalid', requestId);
  }
}

export async function createBankAllocation(
  input: BankLineAllocationInputView,
  idempotencyKey: string,
  signal?: AbortSignal
): Promise<{ allocation: BankAllocation; replayed: boolean; correlationId: string }> {
  const token = storedSessionToken();
  if (!token) throw new BankAllocationError('session', null);

  const requestId = clientRequestId();
  let res: Response;
  try {
    res = await fetch(`${API_BASE}${BANK_ALLOCATIONS_PATH}`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        'X-Correlation-Id': requestId,
        'Idempotency-Key': idempotencyKey,
      },
      body: JSON.stringify(input),
      cache: 'no-store',
      signal,
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') throw err;
    throw new BankAllocationError('unavailable', requestId);
  }

  let body: unknown = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }

  if (res.status !== 200 && res.status !== 201) throw classifyError(res.status, body, requestId);

  if (!isObject(body)) throw new BankAllocationError('invalid', requestId);
  try {
    if (!closed(body, ['data', 'meta'])) throw new Error('invalid');
    if (!isObject(body.meta) || typeof body.meta.correlation_id !== 'string') {
      throw new Error('invalid');
    }
    if (!body.meta.correlation_id.trim()) throw new Error('invalid');
    return {
      allocation: decodeBankAllocation(body.data),
      replayed: res.status === 200,
      correlationId: body.meta.correlation_id,
    };
  } catch {
    throw new BankAllocationError('invalid', requestId);
  }
}

export async function reverseBankAllocation(
  allocationId: string,
  input: BankAllocationReversalInput,
  signal?: AbortSignal
): Promise<{ reversal: BankAllocationReversal; correlationId: string }> {
  const token = storedSessionToken();
  if (!token) throw new BankAllocationError('session', null);

  const requestId = clientRequestId();
  let res: Response;
  try {
    res = await fetch(`${API_BASE}${reverseBankAllocationPath(allocationId)}`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        'X-Correlation-Id': requestId,
      },
      body: JSON.stringify(input),
      cache: 'no-store',
      signal,
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') throw err;
    throw new BankAllocationError('unavailable', requestId);
  }

  let body: unknown = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }

  if (res.status !== 200) throw classifyError(res.status, body, requestId);

  if (!isObject(body)) throw new BankAllocationError('invalid', requestId);
  try {
    if (!closed(body, ['data', 'meta'])) throw new Error('invalid');
    if (!isObject(body.meta) || typeof body.meta.correlation_id !== 'string') {
      throw new Error('invalid');
    }
    if (!body.meta.correlation_id.trim()) throw new Error('invalid');
    return {
      reversal: decodeBankAllocationReversal(body.data),
      correlationId: body.meta.correlation_id,
    };
  } catch {
    throw new BankAllocationError('invalid', requestId);
  }
}

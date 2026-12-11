import { sessionFetch as fetch } from '@/lib/session-transport';
import type {
  ReturnConditionChecklist,
  ReturnConditionCorrection,
  ReturnConditionCorrectionInput,
  ReturnConditionInput,
  ReturnConditionRecord,
} from '@shipde/contracts';
import { storedSessionToken } from '@/features/branch-activity/api';
import {
  closed,
  CodLedgerApiError,
  clientRequestId,
  isObject,
  isUuid,
  isVnd,
  oneOf,
} from '@/features/cod-ledger/cod-ledger-api';

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';

export const PACKAGE_STATES = ['INTACT', 'DAMAGED'] as const;
export const SEAL_STATES = ['INTACT', 'BROKEN', 'NONE'] as const;
export const ITEM_STATES = ['MATCHES', 'WRONG_ITEM', 'EMPTY'] as const;
export const DAMAGE_STATES = ['NONE', 'MINOR', 'MAJOR'] as const;
export const QUANTITY_RESULTS = ['MATCH', 'SHORT', 'OVER', 'UNVERIFIED'] as const;
export const OUTCOMES = ['OK', 'ISSUE'] as const;
export const CORRECTION_REASONS = ['MISCOUNTED', 'MISREAD', 'FOUND_LATER'] as const;
export const CONDITION_ISSUES = [
  'PACKAGE_DAMAGED',
  'SEAL_BROKEN',
  'WRONG_ITEM',
  'EMPTY_PARCEL',
  'QUANTITY_SHORT',
  'QUANTITY_OVER',
  'GOODS_DAMAGED',
] as const;

export const PACKAGE_LABELS: Record<ReturnConditionInput['package'], string> = {
  INTACT: 'Nguyên vẹn',
  DAMAGED: 'Rách / móp méo',
};

export const SEAL_LABELS: Record<ReturnConditionInput['seal'], string> = {
  INTACT: 'Còn nguyên niêm phong',
  BROKEN: 'Đã rách niêm phong',
  NONE: 'Không có tem niêm phong',
};

export const ITEM_LABELS: Record<ReturnConditionInput['item'], string> = {
  MATCHES: 'Đúng sản phẩm đã gửi',
  WRONG_ITEM: 'Sai sản phẩm / tráo hàng',
  EMPTY: 'Kiện rỗng (không có hàng)',
};

export const DAMAGE_LABELS: Record<ReturnConditionInput['damage'], string> = {
  NONE: 'Không hư hại',
  MINOR: 'Hư hại nhẹ',
  MAJOR: 'Hư hại nặng / vỡ hỏng',
};

export const ISSUE_LABELS: Record<ReturnConditionChecklist['issues'][number], string> = {
  PACKAGE_DAMAGED: 'Bao bì hư hỏng',
  SEAL_BROKEN: 'Niêm phong bị rách',
  WRONG_ITEM: 'Sai sản phẩm',
  EMPTY_PARCEL: 'Kiện hàng rỗng',
  QUANTITY_SHORT: 'Thiếu số lượng',
  QUANTITY_OVER: 'Thừa số lượng',
  GOODS_DAMAGED: 'Hàng hóa hư hại',
};

export const REASON_LABELS: Record<ReturnConditionCorrectionInput['reason'], string> = {
  MISCOUNTED: 'Đếm nhầm số lượng',
  MISREAD: 'Ghi nhầm tình trạng',
  FOUND_LATER: 'Tìm thấy hàng / thông tin bổ sung sau đó',
};

const TIMESTAMP =
  /^(\d{4})-(\d{2})-(\d{2})T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/i;

function isTimestamp(v: unknown): v is string {
  const m = typeof v === 'string' ? TIMESTAMP.exec(v) : null;
  if (!m) return false;
  const day = new Date(0);
  day.setUTCFullYear(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return day.getUTCMonth() === Number(m[2]) - 1 && day.getUTCDate() === Number(m[3]);
}

const CHECKLIST_KEYS = [
  'id',
  'receipt_id',
  'shipment_id',
  'waybill',
  'package',
  'seal',
  'item',
  'damage',
  'quantity',
  'outcome',
  'issues',
  'checked_at',
  'checked_by',
];

const QUANTITY_KEYS = ['received', 'expected', 'result'];

const CORRECTION_KEYS = ['revision', 'reason', 'previous', 'corrected_at', 'corrected_by'];

const PREVIOUS_KEYS = ['package', 'seal', 'item', 'received_quantity', 'damage', 'outcome'];

const RECORD_KEYS = ['checklist', 'revision', 'corrected_at', 'corrected_by', 'corrections'];

export function isConditionChecklist(v: unknown): v is ReturnConditionChecklist {
  if (
    !isObject(v) ||
    !closed(v, CHECKLIST_KEYS) ||
    !isUuid(v.id) ||
    !isUuid(v.receipt_id) ||
    !isUuid(v.shipment_id) ||
    typeof v.waybill !== 'string' ||
    v.waybill.trim() === '' ||
    !oneOf(PACKAGE_STATES, v.package) ||
    !oneOf(SEAL_STATES, v.seal) ||
    !oneOf(ITEM_STATES, v.item) ||
    !oneOf(DAMAGE_STATES, v.damage) ||
    !oneOf(OUTCOMES, v.outcome) ||
    !Array.isArray(v.issues) ||
    !v.issues.every((i) => oneOf(CONDITION_ISSUES, i)) ||
    !isTimestamp(v.checked_at) ||
    !isUuid(v.checked_by)
  ) {
    return false;
  }
  const qty = v.quantity;
  if (
    !isObject(qty) ||
    !closed(qty, QUANTITY_KEYS) ||
    !isVnd(qty.received, 0) ||
    (qty.expected !== null && !isVnd(qty.expected, 0)) ||
    !oneOf(QUANTITY_RESULTS, qty.result)
  ) {
    return false;
  }
  if ((v.item === 'EMPTY') !== (qty.received === 0)) return false;
  if ((v.outcome === 'ISSUE') !== v.issues.length > 0) return false;
  return true;
}

function isConditionCorrection(v: unknown): v is ReturnConditionCorrection {
  if (
    !isObject(v) ||
    !closed(v, CORRECTION_KEYS) ||
    !isVnd(v.revision, 2) ||
    !oneOf(CORRECTION_REASONS, v.reason) ||
    !isTimestamp(v.corrected_at) ||
    !isUuid(v.corrected_by)
  ) {
    return false;
  }
  const prev = v.previous;
  return (
    isObject(prev) &&
    closed(prev, PREVIOUS_KEYS) &&
    oneOf(PACKAGE_STATES, prev.package) &&
    oneOf(SEAL_STATES, prev.seal) &&
    oneOf(ITEM_STATES, prev.item) &&
    isVnd(prev.received_quantity, 0) &&
    oneOf(DAMAGE_STATES, prev.damage) &&
    oneOf(OUTCOMES, prev.outcome)
  );
}

export function isConditionRecord(v: unknown): v is ReturnConditionRecord {
  if (
    !isObject(v) ||
    !closed(v, RECORD_KEYS) ||
    !isConditionChecklist(v.checklist) ||
    !isVnd(v.revision, 1) ||
    !Array.isArray(v.corrections) ||
    !v.corrections.every(isConditionCorrection)
  ) {
    return false;
  }
  if (v.revision === 1) {
    return v.corrected_at === null && v.corrected_by === null && v.corrections.length === 0;
  }
  return (
    isTimestamp(v.corrected_at) && isUuid(v.corrected_by) && v.corrections.length === v.revision - 1
  );
}

const metaId = (body: unknown) =>
  isObject(body) && isObject(body.meta) && typeof body.meta.correlation_id === 'string'
    ? body.meta.correlation_id || null
    : null;

const errorCode = (body: unknown) =>
  isObject(body) && isObject(body.error) && typeof body.error.code === 'string'
    ? body.error.code
    : null;

export function decodeConditionRecord(
  body: unknown
): { record: ReturnConditionRecord; correlationId: string } | null {
  if (
    !isObject(body) ||
    !closed(body, ['data', 'meta']) ||
    !isObject(body.meta) ||
    typeof body.meta.correlation_id !== 'string' ||
    body.meta.correlation_id.trim() === ''
  ) {
    return null;
  }
  if (!isConditionRecord(body.data)) return null;
  return { record: body.data, correlationId: body.meta.correlation_id };
}

export function decodeConditionChecklist(
  body: unknown
): { checklist: ReturnConditionChecklist; correlationId: string } | null {
  if (
    !isObject(body) ||
    !closed(body, ['data', 'meta']) ||
    !isObject(body.meta) ||
    typeof body.meta.correlation_id !== 'string' ||
    body.meta.correlation_id.trim() === ''
  ) {
    return null;
  }
  if (!isConditionChecklist(body.data)) return null;
  return { checklist: body.data, correlationId: body.meta.correlation_id };
}

export function parseQuantityInput(raw: string): number | null {
  const trimmed = raw.trim();
  if (!/^\d{1,5}$/.test(trimmed)) return null;
  const num = Number(trimmed);
  return Number.isSafeInteger(num) && num >= 0 && num <= 99999 ? num : null;
}

export interface ConditionQuery {
  receiptId: string;
  attempt: number;
}

export type ConditionLoadResult =
  | { status: 'recorded'; record: ReturnConditionRecord; correlationId: string }
  | { status: 'not-recorded'; correlationId: string }
  | { status: 'not-found'; correlationId: string };

export async function loadReturnCondition(
  token: string,
  query: ConditionQuery,
  signal: AbortSignal
): Promise<ConditionLoadResult> {
  const path = `/api/v1/returns/scans/${encodeURIComponent(query.receiptId)}/condition`;
  let response: Response;
  try {
    response = await fetch(`${API_BASE}${path}`, {
      cache: 'no-store',
      signal,
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
    });
  } catch (error) {
    if (signal.aborted) throw error;
    throw new CodLedgerApiError('unavailable', clientRequestId());
  }

  const header = response.headers.get('x-correlation-id');
  if (response.status === 404) {
    const body: unknown = await response.json().catch(() => null);
    const correlationId = metaId(body) || header || clientRequestId();
    if (errorCode(body) === 'CONDITION_NOT_RECORDED') {
      return { status: 'not-recorded', correlationId };
    }
    return { status: 'not-found', correlationId };
  }

  if (response.status !== 200) {
    let kind: 'session' | 'stale-session' | 'forbidden' | 'validation' | 'unavailable' =
      'unavailable';
    if (response.status === 401) {
      kind = storedSessionToken() === token ? 'session' : 'stale-session';
    } else if (response.status === 403) {
      kind = 'forbidden';
    } else if (response.status === 400) {
      kind = 'validation';
    }
    const fallback = header || clientRequestId();
    const details = response.json().then(metaId, () => null);
    throw new CodLedgerApiError(
      kind,
      fallback,
      details.then((id) => id ?? fallback)
    );
  }

  const body: unknown = await response.json().catch(() => null);
  const correlationId = metaId(body) || header || clientRequestId();
  const decoded = decodeConditionRecord(body);
  if (!decoded) throw new CodLedgerApiError('unavailable', correlationId);
  return { status: 'recorded', record: decoded.record, correlationId: decoded.correlationId };
}

export type ConditionMutationKind =
  | 'session'
  | 'stale-session'
  | 'second-person'
  | 'forbidden'
  | 'already-recorded'
  | 'revision-stale'
  | 'conflict'
  | 'no-change'
  | 'validation'
  | 'unavailable';

const MUTATION_MESSAGES: Record<ConditionMutationKind, string> = {
  session: 'Phiên đăng nhập không còn hiệu lực.',
  'stale-session': 'Tab này đang dùng phiên cũ; một tab khác đã đăng nhập lại.',
  'second-person':
    'Người hiệu chỉnh phải là nhân sự khác với người lập hoặc người hiệu chỉnh biên bản gần nhất.',
  forbidden: 'Vai trò hoặc phạm vi kho của bạn chưa được cấp quyền ghi biên bản kiểm hàng hoàn.',
  'already-recorded': 'Biên bản tình trạng cho phiếu nhận này đã được ghi trước đó. Hãy tải lại.',
  'revision-stale': 'Biên bản đã được người khác cập nhật sang phiên bản mới hơn. Hãy tải lại.',
  conflict: 'Yêu cầu bị xung đột trạng thái hoặc khoá chống trùng. Hãy tải lại rồi thử lại.',
  'no-change': 'Nội dung hiệu chỉnh giống hệt biên bản hiện tại.',
  validation: 'Thông tin kiểm tra chưa hợp lệ (kiện rỗng phải có số lượng bằng 0).',
  unavailable: 'Chưa lưu được biên bản lúc này. Các lựa chọn trên màn hình vẫn được giữ nguyên.',
};

export class ReturnConditionMutationError extends Error {
  constructor(
    readonly kind: ConditionMutationKind,
    readonly correlationId: string | null
  ) {
    super(MUTATION_MESSAGES[kind]);
    this.name = 'ReturnConditionMutationError';
  }
}

function mapMutationError(
  status: number,
  body: unknown,
  token: string,
  header: string | null
): ReturnConditionMutationError {
  const correlationId = metaId(body) || header || clientRequestId();
  const code = errorCode(body);
  let kind: ConditionMutationKind = 'unavailable';
  if (status === 401) {
    kind = storedSessionToken() === token ? 'session' : 'stale-session';
  } else if (status === 403) {
    kind = code === 'SECOND_PERSON_REQUIRED' ? 'second-person' : 'forbidden';
  } else if (status === 409) {
    if (code === 'CONDITION_ALREADY_RECORDED') kind = 'already-recorded';
    else if (code === 'CONDITION_REVISION_STALE') kind = 'revision-stale';
    else kind = 'conflict';
  } else if (status === 400) {
    kind = code === 'NO_CHANGE' ? 'no-change' : 'validation';
  }
  return new ReturnConditionMutationError(kind, correlationId);
}

export async function recordReturnCondition(
  token: string,
  receiptId: string,
  input: ReturnConditionInput,
  idempotencyKey: string,
  signal: AbortSignal
): Promise<{ checklist: ReturnConditionChecklist; correlationId: string }> {
  const path = `/api/v1/returns/scans/${encodeURIComponent(receiptId)}/condition`;
  let response: Response;
  try {
    response = await fetch(`${API_BASE}${path}`, {
      method: 'POST',
      cache: 'no-store',
      signal,
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
        'Content-Type': 'application/json',
        'Idempotency-Key': idempotencyKey,
      },
      body: JSON.stringify(input),
    });
  } catch (error) {
    if (signal.aborted) throw error;
    throw new ReturnConditionMutationError('unavailable', clientRequestId());
  }

  const header = response.headers.get('x-correlation-id');
  const body: unknown = await response.json().catch(() => null);
  if (response.status !== 201) {
    throw mapMutationError(response.status, body, token, header);
  }
  const decoded = decodeConditionChecklist(body);
  if (!decoded) {
    throw new ReturnConditionMutationError(
      'unavailable',
      metaId(body) || header || clientRequestId()
    );
  }
  return decoded;
}

export async function correctReturnCondition(
  token: string,
  receiptId: string,
  input: ReturnConditionCorrectionInput,
  idempotencyKey: string,
  signal: AbortSignal
): Promise<{ record: ReturnConditionRecord; correlationId: string }> {
  const path = `/api/v1/returns/scans/${encodeURIComponent(receiptId)}/condition/corrections`;
  let response: Response;
  try {
    response = await fetch(`${API_BASE}${path}`, {
      method: 'POST',
      cache: 'no-store',
      signal,
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
        'Content-Type': 'application/json',
        'Idempotency-Key': idempotencyKey,
      },
      body: JSON.stringify(input),
    });
  } catch (error) {
    if (signal.aborted) throw error;
    throw new ReturnConditionMutationError('unavailable', clientRequestId());
  }

  const header = response.headers.get('x-correlation-id');
  const body: unknown = await response.json().catch(() => null);
  if (response.status !== 200) {
    throw mapMutationError(response.status, body, token, header);
  }
  const decoded = decodeConditionRecord(body);
  if (!decoded) {
    throw new ReturnConditionMutationError(
      'unavailable',
      metaId(body) || header || clientRequestId()
    );
  }
  return decoded;
}

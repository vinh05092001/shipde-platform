import type { AuditFinding, components, ShipmentTracking } from '@shipde/contracts';
import { decodeResponse } from '@/features/audit-findings/findings-api';
import type { SessionAnswer } from '@/features/claim-policies/session-request';
import { hasKeys, isRecord, isTimestamp, isUuid, sameUuid } from '../tracking/tracking-api';

export type Intake = components['schemas']['ClaimIntakeRequest'];
type Carrier = ShipmentTracking['carrier_code'];
const STATUSES = ['DRAFT', 'SUBMITTED', 'IN_REVIEW', 'ACCEPTED', 'REJECTED', 'CLOSED'];

export const CATEGORIES = {
  LOST: 'Thất lạc',
  DAMAGED: 'Hư hỏng',
  FEE: 'Sai phí',
  COD: 'Sai COD',
} satisfies Record<Intake['claim_type'], string>;

const REASONS = {
  D1_WEIGHT: 'Chênh lệch khối lượng',
  D2_FREIGHT: 'Chênh lệch cước vận chuyển',
  D3_SURCHARGE: 'Chênh lệch phụ phí',
  D4_DUPLICATE: 'Khoản thu trùng',
  D5_COD_MISMATCH: 'Chênh lệch tiền thu hộ',
  D6_OVERDUE_COD: 'Tiền thu hộ quá hạn',
} as const;

export function initialClaimCategory(
  status: ShipmentTracking['current_status']
): Intake['claim_type'] | null {
  return status === 'DAMAGED' || status === 'LOST' ? status : null;
}

export const needsFinding = (category: Intake['claim_type'] | null) =>
  category === 'FEE' || category === 'COD';

export function eligibleFindings(rows: AuditFinding[], category: Intake['claim_type'] | null) {
  return rows.flatMap((row) => {
    if (!needsFinding(category) || !['OPEN', 'CONFIRMED', 'DISPUTED'].includes(row.status))
      return [];
    const code = row.rule.code;
    if (!Object.hasOwn(REASONS, code) || (category === 'FEE') !== /^D[1-4]_/.test(code)) return [];
    return [{ id: row.finding_id, label: REASONS[code as keyof typeof REASONS], row }];
  });
}

export function intakeBody(
  shipmentId: string,
  type: Intake['claim_type'] | null,
  amount: string,
  note: string,
  selected: string,
  choices: ReturnType<typeof eligibleFindings>
): { body: Intake } | { message: string } {
  if (!type) return { message: 'Chọn loại khiếu nại.' };
  const typed = amount.trim();
  const vnd = Number(typed);
  if (!/^\d+$/.test(typed) || !Number.isSafeInteger(vnd) || vnd < 1)
    return { message: 'Nhập số tiền nguyên dương bằng đồng, không dùng dấu phân cách.' };
  const text = note.normalize('NFC').trim();
  if (/[\x00-\x1f\x7f-\x9f]/.test(note) || [...text].length > 500)
    return { message: 'Ghi chú chỉ được có một dòng, tối đa 500 ký tự.' };
  if (needsFinding(type) && !choices.some((choice) => choice.id === selected))
    return { message: 'Chọn một sai lệch còn hiệu lực của vận đơn này.' };
  return {
    body: {
      shipment_id: shipmentId,
      claim_type: type,
      requested_amount_vnd: vnd,
      ...(needsFinding(type) && { discrepancy_id: selected }),
      ...(text && { note: text }),
    },
  };
}

/** A replay can return a case that has already moved past draft. */
export function decodeIntake(body: unknown, sent: Intake, carrier: Carrier): string | null {
  if (!isRecord(body) || !hasKeys(body, ['data', 'meta'])) return null;
  const { data, meta } = body;
  if (
    !isRecord(data) ||
    !hasKeys(data, [
      'id',
      'shipment_id',
      'claim_type',
      'carrier_code',
      'status',
      'requested_amount_vnd',
      'deadline_at',
    ]) ||
    !isRecord(meta) ||
    !hasKeys(meta, ['correlation_id', 'replayed']) ||
    typeof meta.correlation_id !== 'string' ||
    !meta.correlation_id.trim() ||
    typeof meta.replayed !== 'boolean' ||
    !isUuid(data.id) ||
    !sameUuid(data.shipment_id, sent.shipment_id) ||
    data.claim_type !== sent.claim_type ||
    data.carrier_code !== carrier ||
    typeof data.status !== 'string' ||
    !STATUSES.includes(data.status) ||
    (!meta.replayed && data.status !== 'DRAFT') ||
    !Number.isSafeInteger(data.requested_amount_vnd) ||
    data.requested_amount_vnd !== sent.requested_amount_vnd ||
    (data.deadline_at !== null && !isTimestamp(data.deadline_at))
  )
    return null;
  return data.id;
}

export const decodeIntakeFindings = decodeResponse;

const SAFE_REFERENCE = /^[a-z0-9._:-]{1,128}$/i;
export function referenceOf(answer: SessionAnswer) {
  const meta = isRecord(answer.body) && isRecord(answer.body.meta) ? answer.body.meta : {};
  for (const reference of [meta.correlation_id, answer.headerCorrelation]) {
    if (typeof reference === 'string' && SAFE_REFERENCE.test(reference)) return reference;
  }
  return null;
}

const MESSAGES = {
  VALIDATION_ERROR: 'Kiểm tra loại khiếu nại, số tiền và thông tin đã nhập.',
  FORBIDDEN: 'Bạn chưa có quyền mở hồ sơ khiếu nại.',
  CAPABILITY_DISABLED: 'Cửa hàng chưa bật tính năng khiếu nại.',
  RESOURCE_NOT_FOUND: 'Không tìm thấy vận đơn hoặc sai lệch trong phạm vi được phép.',
  CLAIM_ALREADY_OPEN: 'Vận đơn đã có hồ sơ mở cùng loại. Hãy kiểm tra danh sách khiếu nại.',
  CLAIM_SHIPMENT_INELIGIBLE: 'Trạng thái vận đơn hoặc bằng chứng chưa phù hợp với loại khiếu nại.',
  IDEMPOTENCY_CONFLICT:
    'Yêu cầu này đã được dùng cho nội dung khác. Hãy kiểm tra danh sách khiếu nại trước khi tiếp tục.',
  CONFLICT: 'Chưa thể xác nhận yêu cầu. Hãy thử lại đúng nội dung đã gửi.',
  PAYLOAD_TOO_LARGE: 'Yêu cầu quá dài. Hãy rút ngắn ghi chú.',
} as const;

export const UNCERTAIN = 'Chưa xác nhận được kết quả. Hãy thử lại đúng yêu cầu đã gửi.';

export function intakeFailure(answer: SessionAnswer) {
  const error = isRecord(answer.body) && isRecord(answer.body.error) ? answer.body.error : {};
  const code = typeof error.code === 'string' ? error.code : '';
  const status = answer.status ?? 0;
  const known =
    (status === 400 && code === 'VALIDATION_ERROR') ||
    (status === 403 && (code === 'FORBIDDEN' || code === 'CAPABILITY_DISABLED')) ||
    (status === 404 && code === 'RESOURCE_NOT_FOUND') ||
    (status === 409 &&
      [
        'CLAIM_ALREADY_OPEN',
        'CLAIM_SHIPMENT_INELIGIBLE',
        'IDEMPOTENCY_CONFLICT',
        'CONFLICT',
      ].includes(code)) ||
    status === 413;
  const key = status === 413 ? 'PAYLOAD_TOO_LARGE' : code;
  const field = Array.isArray(error.fields) ? error.fields[0] : null;
  const above =
    status === 400 &&
    code === 'VALIDATION_ERROR' &&
    isRecord(field) &&
    field.field === 'requested_amount_vnd' &&
    field.code === 'ABOVE_DECLARED_VALUE';
  const message = above
    ? 'Số tiền yêu cầu không được vượt giá trị hàng đã khai.'
    : known
      ? MESSAGES[key as keyof typeof MESSAGES]
      : UNCERTAIN;
  return {
    message,
    reference: referenceOf(answer),
    freeze: !known || key === 'CONFLICT' || key === 'IDEMPOTENCY_CONFLICT',
    blocked: key === 'IDEMPOTENCY_CONFLICT',
  };
}

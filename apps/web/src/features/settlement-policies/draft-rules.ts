import type { SettlementPolicy, SettlementPolicyInput } from '@shipde/contracts';
import { isDate, isObject, isUuid } from '@/features/claim-policies/claim-policies-api';
import type { SessionAnswer } from '@/features/claim-policies/session-request';
import { correlationOf, isSettlementPolicy } from './settlement-policies-api';

export const SOURCE_MAX = 512;
export const HOLIDAY_MAX = 60;

/** The form as typed (D20). Numbers stay text until checked; nothing is preselected. */
export interface DraftValues {
  carrier_account_id: string;
  eligibility_days_after_delivery: string;
  batch_weekdays: number[];
  batch_cutoff_time: string;
  transfer_lag_business_days: string;
  holidays: string[];
  source_reference: string;
  effective_from: string;
  effective_to: string;
}
export type DraftField = keyof DraftValues;
export type FieldProblems = Partial<Record<DraftField, string>>;

export const EMPTY_DRAFT: DraftValues = {
  carrier_account_id: '',
  eligibility_days_after_delivery: '',
  batch_weekdays: [],
  batch_cutoff_time: '',
  transfer_lag_business_days: '',
  holidays: [],
  source_reference: '',
  effective_from: '',
  effective_to: '',
};
export const FIELD_ORDER = Object.keys(EMPTY_DRAFT) as DraftField[];

/** Fixed text per field; the same text shows when the API names the field on a 400. */
export const FIELD_MESSAGE: Record<DraftField, string> = {
  carrier_account_id: 'Chọn hoặc nhập mã tài khoản hãng đúng định dạng.',
  eligibility_days_after_delivery: 'Nhập số ngày nguyên từ 0 đến 90.',
  batch_weekdays: 'Chọn ít nhất một ngày chốt phiên.',
  batch_cutoff_time: 'Nhập giờ chốt phiên dạng HH:MM, từ 00:00 đến 23:59.',
  transfer_lag_business_days: 'Nhập số ngày làm việc nguyên từ 0 đến 30.',
  holidays: `Tối đa ${HOLIDAY_MAX} ngày nghỉ khác nhau, mỗi ngày là ngày có thật.`,
  source_reference: `Nhập nguồn hợp đồng, tối đa ${SOURCE_MAX} ký tự, không chứa ký tự điều khiển.`,
  effective_from: 'Chọn ngày bắt đầu hiệu lực có thật.',
  effective_to: 'Để trống hoặc chọn ngày không trước ngày bắt đầu hiệu lực.',
};

const isDraftField = (v: unknown): v is DraftField =>
  typeof v === 'string' && (FIELD_ORDER as string[]).includes(v);
const whole = (v: string, max: number) => /^\d{1,2}$/.test(v) && Number(v) <= max;

/** The A1 create rules (settlement-policy-input.ts), checked before anything is sent. */
export function fieldProblems(v: DraftValues): FieldProblems {
  const bad: FieldProblems = {};
  const flag = (field: DraftField, broken: boolean) => {
    if (broken) bad[field] = FIELD_MESSAGE[field];
  };
  flag('carrier_account_id', !isUuid(v.carrier_account_id.trim()));
  flag('eligibility_days_after_delivery', !whole(v.eligibility_days_after_delivery, 90));
  flag(
    'batch_weekdays',
    v.batch_weekdays.length === 0 ||
      v.batch_weekdays.some((d) => !Number.isInteger(d) || d < 1 || d > 7)
  );
  flag('batch_cutoff_time', !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(v.batch_cutoff_time));
  flag('transfer_lag_business_days', !whole(v.transfer_lag_business_days, 30));
  flag(
    'holidays',
    v.holidays.length > HOLIDAY_MAX ||
      new Set(v.holidays).size !== v.holidays.length ||
      !v.holidays.every(isDate)
  );
  const source = v.source_reference.trim();
  flag('source_reference', !source || [...source].length > SOURCE_MAX || /\p{Cc}/u.test(source));
  flag('effective_from', !isDate(v.effective_from));
  flag(
    'effective_to',
    v.effective_to !== '' &&
      (!isDate(v.effective_to) || (isDate(v.effective_from) && v.effective_to < v.effective_from))
  );
  return bad;
}

/** The published input with every key sent: sorted lists, trimmed source, null open end. */
export type DraftBody = Required<SettlementPolicyInput>;

/** Null while any field breaks a rule. */
export function draftBody(v: DraftValues): DraftBody | null {
  if (Object.keys(fieldProblems(v)).length > 0) return null;
  return {
    carrier_account_id: v.carrier_account_id.trim().toLowerCase(),
    eligibility_days_after_delivery: Number(v.eligibility_days_after_delivery),
    batch_weekdays: [...v.batch_weekdays].sort((a, b) => a - b),
    batch_cutoff_time: v.batch_cutoff_time,
    transfer_lag_business_days: Number(v.transfer_lag_business_days),
    holidays: [...v.holidays].sort(),
    source_reference: v.source_reference.trim(),
    effective_from: v.effective_from,
    effective_to: v.effective_to === '' ? null : v.effective_to,
  };
}

const sameList = <T>(a: readonly T[], b: readonly T[]) =>
  a.length === b.length && a.every((x, i) => x === b[i]);

/** A 201 is used only as a closed DRAFT that stores exactly what was sent (D20). */
export function decodeCreated(data: unknown, sent: DraftBody): SettlementPolicy | null {
  if (!isSettlementPolicy(data) || data.status !== 'DRAFT') return null;
  const same =
    data.carrier_account_id.toLowerCase() === sent.carrier_account_id &&
    data.eligibility_days_after_delivery === sent.eligibility_days_after_delivery &&
    sameList(data.batch_weekdays, sent.batch_weekdays) &&
    data.batch_cutoff_time === sent.batch_cutoff_time &&
    data.transfer_lag_business_days === sent.transfer_lag_business_days &&
    sameList(data.holidays, sent.holidays) &&
    data.source_reference === sent.source_reference &&
    data.effective_from === sent.effective_from &&
    data.effective_to === sent.effective_to;
  return same ? data : null;
}

export type CreateKind =
  | 'created'
  | 'invalid'
  | 'conflict'
  | 'forbidden'
  | 'unknown'
  | 'session'
  | 'replaced';

export interface CreateOutcome {
  kind: CreateKind;
  message: string;
  correlationId: string;
  /** Form fields the API named on a 400; `body` and unknown names are not form fields. */
  fields: DraftField[];
  created: SettlementPolicy | null;
  /** Whether a draft may now exist that the list does not show yet. */
  reload: boolean;
}

const MESSAGES: Record<CreateKind, string> = {
  created: 'Đã tạo bản nháp. Bản nháp cần được gửi duyệt và duyệt trước khi dùng để dự tính mốc.',
  invalid: 'Chính sách chưa hợp lệ. Chưa có bản nháp nào được tạo.',
  conflict: 'Có thay đổi đồng thời trên tài khoản này. Chưa có bản nháp nào được tạo; hãy gửi lại.',
  forbidden: 'Vai trò của bạn chưa được cấp quyền tạo chính sách đối soát.',
  unknown:
    'Chưa rõ kết quả. Danh sách đã được tải lại; hãy kiểm tra trước khi gửi lại, vì gửi lại có thể tạo thêm một bản nháp.',
  session: 'Phiên đăng nhập không còn hiệu lực.',
  replaced:
    'Phiên này đã được thay bằng một lần đăng nhập khác. Tải lại trang để xem bản nháp đã được tạo hay chưa.',
};

function fieldsOf(body: unknown): DraftField[] {
  const error = isObject(body) ? body.error : null;
  const list = isObject(error) && Array.isArray(error.fields) ? error.fields : [];
  return list.flatMap((item) => (isObject(item) && isDraftField(item.field) ? [item.field] : []));
}

/** Maps a create answer (null: none arrived) to fixed text; server messages never show (D20). */
export function createOutcome(
  answer: SessionAnswer | null,
  sent: DraftBody,
  fallbackCorrelation: string
): CreateOutcome {
  const done = (kind: CreateKind, extra: Partial<CreateOutcome> = {}): CreateOutcome => ({
    kind,
    message: MESSAGES[kind],
    correlationId: answer ? correlationOf(answer) : fallbackCorrelation,
    fields: [],
    created: null,
    reload: kind === 'created' || kind === 'unknown',
    ...extra,
  });
  if (answer === null) return done('unknown');
  if (answer.outcome === 'replaced') return done('replaced', { reload: false });
  if (answer.outcome === 'expired') return done('session');
  const { status, body } = answer;
  if (status === 201) {
    const created = isObject(body) ? decodeCreated(body.data, sent) : null;
    return created ? done('created', { created }) : done('unknown');
  }
  if (status === 400) return done('invalid', { fields: fieldsOf(body) });
  if (status === 409) return done('conflict');
  if (status === 403) return done('forbidden');
  return done('unknown');
}

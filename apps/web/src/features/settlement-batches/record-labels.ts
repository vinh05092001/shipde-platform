import type { BatchCommand, FailReason } from './batch-write-api';

/** The API's rules, checked in the browser first (D12); FEAT-BAT-02 D4 and D11 shapes. */
const BATCH_REF = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,63}$/;
const GROUPED = /^(?:\d+|\d{1,3}(?:[. ]\d{3})+)$/;
const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;
const MAX_WAYBILLS = 1_000_000;

export type Parsed<T> = { ok: true; body: T } | { ok: false; field: string };

/** Whole VND, digits with optional `.` or space thousands groups, up to 2^53−1. */
export function parseVnd(raw: string): number | null {
  const text = raw.trim();
  if (!GROUPED.test(text)) return null;
  const value = Number(text.replace(/[. ]/g, ''));
  return Number.isSafeInteger(value) ? value : null;
}

function isDay(raw: string): boolean {
  const m = DAY.exec(raw);
  if (!m) return false;
  const day = new Date(0);
  day.setUTCFullYear(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return day.getUTCMonth() === Number(m[2]) - 1 && day.getUTCDate() === Number(m[3]);
}

type Body<K extends BatchCommand['kind']> = Extract<BatchCommand, { kind: K }>['body'];

export function parseRegister(
  ref: string,
  amount: string,
  count: string
): Parsed<Body<'register'>> {
  const external_batch_ref = ref.trim();
  if (!BATCH_REF.test(external_batch_ref)) return { ok: false, field: 'external_batch_ref' };
  const carrier_reported_amount_vnd = parseVnd(amount);
  if (carrier_reported_amount_vnd === null)
    return { ok: false, field: 'carrier_reported_amount_vnd' };
  if (count.trim() === '')
    return { ok: true, body: { external_batch_ref, carrier_reported_amount_vnd } };
  const stated = parseVnd(count);
  if (stated === null || stated > MAX_WAYBILLS)
    return { ok: false, field: 'carrier_reported_waybill_count' };
  return {
    ok: true,
    body: {
      external_batch_ref,
      carrier_reported_amount_vnd,
      carrier_reported_waybill_count: stated,
    },
  };
}

export function parseTransfer(day: string): Parsed<Body<'transfer'>> {
  return isDay(day)
    ? { ok: true, body: { reported_on: day } }
    : { ok: false, field: 'reported_on' };
}

export function parseBank(amount: string): Parsed<Body<'bank'>> {
  const received_amount_vnd = parseVnd(amount);
  return received_amount_vnd === null
    ? { ok: false, field: 'received_amount_vnd' }
    : { ok: true, body: { received_amount_vnd } };
}

export const FIELD_TEXT: Record<string, string> = {
  external_batch_ref: 'Mã lô: 1–64 ký tự, bắt đầu bằng chữ hoặc số; chỉ gồm chữ, số và . _ / -.',
  carrier_reported_amount_vnd: 'Số tiền hãng báo: số nguyên VND, không âm.',
  carrier_reported_waybill_count: 'Số vận đơn hãng khai: bỏ trống hoặc từ 0 đến 1.000.000.',
  reported_on: 'Ngày hãng báo chuyển: chọn một ngày có thật.',
  received_amount_vnd: 'Tổng ngân hàng nhận: số nguyên VND, không âm (0 là chưa khớp).',
};

export const ACTION_TITLE: Record<BatchCommand['kind'], string> = {
  register: 'Ghi nhận lô mới',
  transfer: 'Ghi nhận hãng chuyển',
  bank: 'Ghi nhận ngân hàng',
};

export const DONE_TEXT: Record<BatchCommand['kind'], string> = {
  register: 'Đã ghi nhận lô. Danh sách đã được tải lại.',
  transfer: 'Đã ghi nhận hãng báo chuyển. Trạng thái ngân hàng không đổi.',
  bank: 'Đã ghi nhận tổng ngân hàng. Trạng thái hãng chuyển không đổi.',
};

/** D14: fixed text per answer; the server's message is never shown. */
export function failText(reason: FailReason, kind: BatchCommand['kind']): string {
  if (reason === 'forbidden')
    return kind === 'bank'
      ? 'Vai trò của bạn chưa được cấp quyền phân bổ tiền ngân hàng (Allocate bank receipt).'
      : 'Vai trò của bạn chưa được cấp quyền nhập đối soát/ngân hàng (Import settlement/bank).';
  return FAIL_TEXT[reason];
}

const FAIL_TEXT: Record<Exclude<FailReason, 'forbidden'>, string> = {
  invalid: 'Máy chủ từ chối dữ liệu. Kiểm tra lại các trường; không có gì thay đổi.',
  'too-large': 'Yêu cầu quá lớn. Không có gì thay đổi.',
  'not-found':
    'Kỳ hoặc lô này không còn hoặc nằm ngoài tài khoản hãng bạn được giao. Không có gì thay đổi.',
  'batch-exists': 'Tài khoản hãng này đã có lô cùng mã. Không có gì thay đổi.',
  'already-reported': 'Hãng đã được ghi nhận chuyển tiền vào một ngày khác. Không có gì thay đổi.',
  'period-closed': 'Kỳ này đã chốt nên không ghi thêm được. Không có gì thay đổi.',
  conflict: 'Lô vừa bị thay đổi ở nơi khác. Hãy tải lại danh sách rồi thử lại.',
};

export const UNKNOWN_TEXT =
  'Chưa rõ yêu cầu đã được ghi hay chưa. Gửi lại đúng yêu cầu này, hoặc huỷ và tải lại danh sách để kiểm tra.';

/** D13: BATCH_EXISTS on the resend of an unknown register may be the earlier send itself. */
export const RESENT_EXISTS_TEXT =
  'Lô cùng mã đã có: có thể lần gửi trước đã ghi nhận lô này. Hãy tải lại danh sách để kiểm tra.';

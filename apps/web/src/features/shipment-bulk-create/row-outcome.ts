import { FAILURE_TEXT } from '../shipment-create/create-outcome';
import type { BulkJob, BulkRow, RowError } from './bulk-api';

/** How a row reads (D19); codes are mapped to words and server text is never shown. */
export interface RowView {
  tone: 'ok' | 'warn' | 'risk' | 'wait';
  text: string;
  next: string | null;
}

const NO_RESEND = 'không gửi tạo lại riêng dòng này';

/** Why a create was refused, from its code and fields only. */
export function reasonOf(error: RowError): string {
  const unusable = error.fields.some((f) => f.code === 'ACCOUNT_NOT_USABLE');
  const v = error.current_version;
  const reasons: Record<string, string> = {
    VERSION_CONFLICT: `bản nháp đã có phiên bản mới hơn${v ? ` (phiên bản ${v})` : ''}`,
    SHIPMENT_CREATE_EXISTS: 'bản nháp đã được gửi tạo vận đơn từ nơi khác',
    RESOURCE_NOT_FOUND: 'không tìm thấy bản nháp trong phạm vi của bạn',
    SCOPE_FORBIDDEN: 'bạn không có quyền với kho của bản nháp này',
    SESSION_INVALID: 'phiên đăng nhập đã hết hạn',
    CARRIER_UNSUPPORTED: 'hãng chưa hỗ trợ tạo vận đơn cho tài khoản này',
    CARRIER_UNAVAILABLE: 'hãng tạm thời không phục vụ',
    CARRIER_ADDRESS_NOT_MAPPED: 'địa chỉ chưa khớp danh mục địa chỉ của hãng',
  };
  if (unusable) return 'tài khoản hãng không dùng được cho bản nháp này';
  if (Object.hasOwn(reasons, error.code)) return reasons[error.code];
  return error.code === 'VALIDATION_ERROR'
    ? 'nội dung bản nháp chưa hợp lệ để tạo vận đơn'
    : `yêu cầu bị từ chối (mã ${error.status})`;
}

function refusedNext(error: RowError): string {
  if (error.next_action === 'LOGIN') return 'Đăng nhập lại rồi gửi lại đúng lô này.';
  if (error.code === 'VERSION_CONFLICT')
    return 'Mở bản nháp, kiểm tra phiên bản mới rồi chọn lại cho một lô mới.';
  if (error.code === 'CARRIER_UNAVAILABLE') return 'Gửi lại đúng lô này sau ít phút.';
  return 'Mở bản nháp để xem và xử lý.';
}

export function rowView(row: BulkRow | undefined): RowView {
  if (!row) return { tone: 'wait', text: 'Đang chờ', next: null };
  if (row.outcome === 'REJECTED')
    return {
      tone: 'warn',
      text: `Bị từ chối, chưa gửi gì cho dòng này: ${reasonOf(row.error)}.`,
      next: refusedNext(row.error),
    };
  if (row.outcome === 'NOT_CONFIRMED') {
    if (row.error.code === 'ROW_NOT_CONFIRMED')
      return {
        tone: 'risk',
        text: 'Chưa xác nhận được kết quả dòng này; hãng có thể đã tạo vận đơn.',
        next: `Gửi lại đúng lô này để hệ thống kiểm tra lại; ${NO_RESEND}.`,
      };
    return {
      tone: 'risk',
      text: `Dòng này đã được gửi trước đó, nay bị từ chối (${reasonOf(row.error)}); hãng có thể đã tạo vận đơn.`,
      next: `Nhờ người có quyền với bản nháp này kiểm tra; ${NO_RESEND}.`,
    };
  }
  const c = row.command;
  if (c.status === 'CREATED')
    return { tone: 'ok', text: `Đã tạo vận đơn ${c.waybill_code}.`, next: null };
  if (c.status === 'CREATE_FAILED')
    return {
      tone: 'warn',
      text: `Tạo vận đơn thất bại. ${c.failure_code ? FAILURE_TEXT[c.failure_code] : ''}`.trim(),
      next: 'Tạo bản nháp mới từ đơn gốc rồi gửi lại.',
    };
  if (c.status === 'CREATING')
    return { tone: 'risk', text: 'Đang chờ kết quả từ hãng.', next: 'Xem lại kết quả sau.' };
  return {
    tone: 'risk',
    text: 'Chưa rõ hãng đã tạo vận đơn hay chưa.',
    next:
      c.next_action === 'MANUAL_RECONCILIATION'
        ? `Cần người có quyền đối soát thủ công với hãng; ${NO_RESEND}.`
        : `Hệ thống đang đối soát với hãng; ${NO_RESEND}.`,
  };
}

/** What the batch as a whole allows next (D17, D18). */
export type BatchAction = 'poll' | 'resend' | 'finish' | 'none';

export function batchAction(job: BulkJob | null, sentUnanswered: boolean): BatchAction {
  if (!job) return sentUnanswered ? 'resend' : 'none';
  if (job.next_action === 'POLL') return 'poll';
  return job.next_action === 'REPEAT_BATCH' ? 'resend' : 'finish';
}

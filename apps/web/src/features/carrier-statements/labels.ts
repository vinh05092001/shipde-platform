import type { CarrierStatementImport } from '@shipde/contracts';
import type { FileProblem } from './statement-file';
import type { FailureKind } from './statement-upload-api';

type Batch = CarrierStatementImport['batches'][number];
type Issue = CarrierStatementImport['issues'][number];

/** D32: what each status means for the money in the file. */
export const STATUS_TEXT: Record<
  CarrierStatementImport['status'],
  { label: string; badge: string; detail: string }
> = {
  STAGED: {
    label: 'Đã kiểm tra, hợp lệ',
    badge: 'badge-ok',
    detail:
      'Mọi dòng đọc được và mọi lô khớp tổng hãng khai. Bảng kê chưa được đưa vào dữ liệu đối soát.',
  },
  BLOCKED: {
    label: 'Bị chặn',
    badge: 'badge-risk',
    detail:
      'Có dòng lỗi chặn hoặc lô không khớp tổng hãng khai. Không dữ liệu nào trong tệp được dùng; mọi dòng vẫn được lưu để xem lại.',
  },
};

export const CONTROL_TEXT: Record<Batch['control_status'], { label: string; badge: string }> = {
  MATCHED: { label: 'Khớp', badge: 'badge-ok' },
  MISMATCH: { label: 'Không khớp', badge: 'badge-risk' },
  UNVERIFIABLE: { label: 'Không kiểm được (có dòng lỗi)', badge: 'badge-warn' },
};

export const SEVERITY_TEXT: Record<Issue['severity'], string> = {
  BLOCKING: 'Chặn',
  WARNING: 'Cảnh báo',
};

const ISSUE_CODES: Record<string, string> = {
  REQUIRED: 'Thiếu giá trị',
  INVALID_FORMAT: 'Sai định dạng',
  INVALID_DATE: 'Ngày không tồn tại',
  INVALID_AMOUNT: 'Số tiền không phải số nguyên VND hợp lệ',
  INVALID_WEIGHT: 'Khối lượng không hợp lệ',
  EXTRA_COLUMNS: 'Có ô thừa ngoài tiêu đề',
  BATCH_TOTAL_INCONSISTENT: 'Tổng lô khác dòng đầu của lô',
  DATA_INCOMPLETE: 'Thiếu dữ liệu (chỉ cảnh báo)',
  DUPLICATE_WAYBILL: 'Vận đơn lặp trong lô (chỉ cảnh báo)',
};
/** An unknown code is shown as the code itself (it is a closed UPPER_SNAKE token, not text). */
export const issueCodeText = (code: string) => ISSUE_CODES[code] ?? code;

export const FILE_PROBLEM_TEXT: Record<FileProblem, string> = {
  'not-csv': 'Chọn một tệp .csv (tên tối đa 255 ký tự).',
  empty: 'Tệp trống. Chọn tệp bảng kê có dữ liệu.',
  'not-utf8': 'Tệp không phải văn bản UTF-8. Hãy lưu lại bảng kê dưới dạng CSV UTF-8 rồi chọn lại.',
};

export const FAILURE_TITLE: Record<FailureKind, string> = {
  session: 'Phiên đăng nhập đã hết hạn',
  forbidden: 'Không có quyền nhập bảng kê hãng',
  invalid: 'Bảng kê chưa được nhận',
  'too-large': 'Tệp quá lớn',
  unknown: 'Chưa rõ kết quả tải lên',
};

export const FAILURE_TEXT: Record<Exclude<FailureKind, 'invalid'>, string> = {
  session: 'Đăng nhập lại để tiếp tục. Tệp chưa được ghi nhận.',
  forbidden:
    'Vai trò của bạn cần quyền reconciliation:import_settlement_bank (Chủ shop, Kế toán, Tài chính). Không có dữ liệu nào bị thay đổi.',
  'too-large': 'Tệp vượt giới hạn dung lượng nhập. Hãy tách bảng kê thành các tệp nhỏ hơn.',
  unknown:
    'Máy chủ chưa trả lời rõ ràng. Thử lại an toàn: cùng tệp cho cùng tài khoản luôn trả về đúng bản đã nhập, không tạo bản trùng.',
};

/** D33: one fixed message per `field:code`; server text is never shown. */
const FIELD_CODES: Record<string, string> = {
  'body:INVALID_TYPE': 'Yêu cầu tải lên không đúng dạng. Tải lại trang rồi thử lại.',
  'body:UNKNOWN_FIELD': 'Yêu cầu tải lên có trường không được hỗ trợ. Tải lại trang rồi thử lại.',
  'body:INVALID_JSON': 'Yêu cầu tải lên bị hỏng khi gửi. Tải lại trang rồi thử lại.',
  'carrier_account_id:NOT_FOUND':
    'Không tìm thấy tài khoản hãng này trong phạm vi của bạn (hoặc tài khoản chưa kết nối).',
  'carrier_account_id:INVALID_FORMAT': 'Mã tài khoản hãng không đúng định dạng.',
  'file_name:INVALID_FORMAT': 'Tên tệp phải kết thúc bằng .csv, tối đa 255 ký tự.',
  'content:REQUIRED': 'Tệp không có nội dung.',
  'content:INVALID_CONTENT': 'Nội dung tệp có ký tự không hợp lệ.',
  'content:FILE_PARSE_ERROR': 'Không đọc được tệp CSV.',
  'content:UNKNOWN_COLUMN': 'Tệp có cột lạ hoặc cột lặp, không theo mẫu bảng kê v1.',
  'content:MISSING_COLUMN': 'Tệp thiếu cột bắt buộc của mẫu bảng kê v1.',
  'content:EMPTY_FILE': 'Tệp chỉ có dòng tiêu đề, không có dòng dữ liệu.',
  'content:INVALID_FILE_TYPE': 'Loại tệp không được hỗ trợ; chỉ nhận CSV.',
  'content:MALWARE_DETECTED': 'Tệp bị chặn bởi kiểm tra an toàn.',
};
export function fieldMessages(fields: string[]): string[] {
  const known = [...new Set(fields.flatMap((f) => (FIELD_CODES[f] ? [FIELD_CODES[f]] : [])))];
  return known.length ? known : ['Yêu cầu không hợp lệ. Kiểm tra mã tài khoản và tệp rồi thử lại.'];
}

const VND = new Intl.NumberFormat('vi-VN');
export const vnd = (amount: number) => `${VND.format(amount)} ₫`;

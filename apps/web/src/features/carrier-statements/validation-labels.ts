import type {
  CarrierStatementPromotion,
  CarrierStatementValidation,
  CarrierStatementValidationIssueLine,
} from '@shipde/contracts';
import { issueCodeText, SEVERITY_TEXT } from './labels';
import type { ValidationKind } from './validation-api';
import type { ValidationIssuesKind } from './validation-issues-api';
import {
  isIssueFilterEmpty,
  type ValidationIssueField,
  type ValidationIssueFilter,
  type ValidationIssueSeverity,
} from './validation-issues-decode';

type Report = CarrierStatementValidation;
type Reason = Report['blocking_reasons'][number];
type Group = Report['issues'][number];

/** D16: one fixed sentence per blocking reason. */
export const REASON_TEXT: Record<Reason, string> = {
  LINE_ERRORS: 'Có dòng lỗi chặn: thiếu hoặc sai giá trị bắt buộc.',
  BATCH_MISMATCH: 'Có lô có tổng cộng dòng khác tổng hãng khai.',
  BATCH_UNVERIFIABLE: 'Có lô không kiểm được tổng vì có dòng lỗi trong lô.',
  LINES_UNACCOUNTED:
    'Số dòng đã lưu không khớp số dòng ghi nhận lúc nhập: có dòng bị thiếu, không được dùng bảng kê này.',
};

export interface Headline {
  tone: 'ok' | 'warn' | 'risk';
  title: string;
  detail: string;
}

export type PromotionReceipt = Pick<CarrierStatementPromotion, 'import_id' | 'revision'>;

/** D16: keep the validation result separate from the verified promotion of this revision. */
export function headlineOf(report: Report, receipt?: PromotionReceipt): Headline {
  if (!report.promotable)
    return {
      tone: 'risk',
      title: 'Không dùng được: bảng kê bị chặn',
      detail: 'Xem các lý do dưới đây. Không dữ liệu nào trong bảng kê này được dùng.',
    };
  const promoted =
    receipt?.import_id.toLowerCase() === report.import_id.toLowerCase() &&
    receipt.revision === report.revision;
  const promotionDetail = promoted
    ? 'Bảng kê đã được đưa vào đối soát.'
    : 'Bảng kê chưa được đưa vào đối soát.';
  const title = promoted ? 'Đã đưa vào đối soát' : 'Sẵn sàng đưa vào đối soát';
  if (report.non_blocking.issue_count > 0)
    return {
      tone: 'warn',
      title: `${title}, có cảnh báo`,
      detail: `Cảnh báo không chặn bảng kê; chỉ những kiểm tra cần dữ liệu bị thiếu sẽ không chạy được cho các dòng đó. ${promotionDetail}`,
    };
  return {
    tone: 'ok',
    title,
    detail: `Không có vấn đề chặn và mọi dòng đều có mặt. ${promotionDetail}`,
  };
}

/** D16: "2, 4, 7" and, when the group has more lines than rows shown, "và N dòng khác". */
export function rowsLine(group: Group): string {
  const shown = group.first_rows.join(', ');
  const more = group.line_count - group.first_rows.length;
  return more > 0 ? `${shown} và ${more} dòng khác` : shown;
}

export interface ValidationMessage {
  tone: 'warn' | 'risk';
  title: string;
  detail: string;
  /** The same GET may be sent again from the panel. */
  canReload: boolean;
}

/** D17: the message of every outcome but `loaded`. Server text is never used. */
export const VALIDATION_MESSAGES: Record<Exclude<ValidationKind, 'loaded'>, ValidationMessage> = {
  session: {
    tone: 'warn',
    title: 'Phiên đăng nhập đã hết hạn',
    detail: 'Đăng nhập lại để xem kết quả kiểm tra bảng kê.',
    canReload: false,
  },
  forbidden: {
    tone: 'risk',
    title: 'Không có quyền xem kết quả kiểm tra (403)',
    detail: 'Liên hệ chủ cửa hàng để được cấp quyền nhập bảng kê hãng.',
    canReload: false,
  },
  'not-found': {
    tone: 'risk',
    title: 'Không tìm thấy bảng kê (404)',
    detail: 'Bảng kê không tồn tại hoặc thuộc tài khoản hãng ngoài phạm vi của bạn.',
    canReload: false,
  },
  replaced: {
    tone: 'warn',
    title: 'Phiên đăng nhập đã được thay bằng một lần đăng nhập khác',
    detail: 'Tải lại trang để xem kết quả kiểm tra với phiên hiện tại.',
    canReload: false,
  },
  unknown: {
    tone: 'warn',
    title: 'Chưa tải được kết quả kiểm tra',
    detail:
      'Không có gì thay đổi. Thử tải lại; nếu lỗi lặp lại, gửi mã tra cứu cho bộ phận hỗ trợ.',
    canReload: true,
  },
};

/** FEAT-IMP-02 Slice B2 (D21): Vietnamese labels for all 15 closed validation issue columns. */
export const ISSUE_FIELD_LABELS: Record<ValidationIssueField, string> = {
  row_structure: 'Cấu trúc dòng CSV',
  waybill: 'Mã vận đơn',
  source_order_id: 'Mã đơn nguồn',
  batch_ref: 'Mã lô bảng kê',
  reported_on: 'Ngày đối soát',
  cod_vnd: 'Tiền thu hộ (COD)',
  fee_base_vnd: 'Cước chính',
  fee_surcharge_vnd: 'Phụ phí',
  fee_cod_vnd: 'Phí thu hộ',
  fee_insurance_vnd: 'Phí bảo hiểm',
  fee_return_vnd: 'Phí hoàn hàng',
  fee_vat_vnd: 'Thuế VAT',
  charged_weight_g: 'Khối lượng tính cước',
  batch_total_cod_vnd: 'Tổng COD hãng khai',
  batch_total_fee_vnd: 'Tổng phí hãng khai',
};

export const issueFieldText = (field: string): string =>
  Object.hasOwn(ISSUE_FIELD_LABELS, field)
    ? ISSUE_FIELD_LABELS[field as ValidationIssueField]
    : 'Cột khác';

export const ISSUE_LINE_STATUS_TEXT: Record<
  CarrierStatementValidationIssueLine['status'],
  { label: string; badge: string }
> = {
  ERROR: { label: 'Lỗi chặn', badge: 'badge-risk' },
  WARNING: { label: 'Cảnh báo', badge: 'badge-warn' },
};

export const ISSUE_SEVERITY_BADGE: Record<
  ValidationIssueSeverity,
  { label: string; badge: string }
> = {
  BLOCKING: { label: SEVERITY_TEXT.BLOCKING, badge: 'badge-risk' },
  WARNING: { label: SEVERITY_TEXT.WARNING, badge: 'badge-warn' },
};

export interface ValidationIssuesMessage {
  tone: 'warn' | 'risk';
  title: string;
  detail: string;
  canRetry: boolean;
  canRestart: boolean;
}

/** FEAT-IMP-02 Slice B2 (D20): fixed Vietnamese copy per failure kind; server text is never shown. */
export const VALIDATION_ISSUES_MESSAGES: Record<
  Exclude<ValidationIssuesKind, 'loaded'>,
  ValidationIssuesMessage
> = {
  session: {
    tone: 'warn',
    title: 'Phiên đăng nhập đã hết hạn',
    detail: 'Đăng nhập lại để tiếp tục xem danh sách dòng có vấn đề.',
    canRetry: false,
    canRestart: false,
  },
  forbidden: {
    tone: 'risk',
    title: 'Không có quyền xem chi tiết dòng vấn đề (403)',
    detail: 'Liên hệ chủ cửa hàng để được cấp quyền nhập bảng kê hãng.',
    canRetry: false,
    canRestart: false,
  },
  'not-found': {
    tone: 'risk',
    title: 'Không tìm thấy bảng kê để đọc dòng vấn đề (404)',
    detail: 'Bảng kê không tồn tại hoặc thuộc tài khoản hãng ngoài phạm vi của bạn.',
    canRetry: false,
    canRestart: false,
  },
  replaced: {
    tone: 'warn',
    title: 'Phiên đăng nhập đã đổi ở thẻ khác',
    detail: 'Tải lại trang để xem danh sách dòng vấn đề theo phiên hiện tại.',
    canRetry: false,
    canRestart: false,
  },
  'stale-cursor': {
    tone: 'warn',
    title: 'Con trỏ trang không còn khớp bộ lọc hoặc dữ liệu hiện tại',
    detail: 'Không có gì thay đổi. Tải lại từ trang đầu để xem đúng thứ tự dòng.',
    canRetry: false,
    canRestart: true,
  },
  unknown: {
    tone: 'warn',
    title: 'Chưa tải được danh sách dòng có vấn đề',
    detail: 'Không có gì thay đổi. Thử lại; nếu lỗi lặp lại, gửi mã tra cứu cho bộ phận hỗ trợ.',
    canRetry: true,
    canRestart: false,
  },
};

export function activeFilterDescriptions(filter: ValidationIssueFilter): string[] {
  const parts: string[] = [];
  if (filter.severity) parts.push(`Mức độ: ${SEVERITY_TEXT[filter.severity]}`);
  if (filter.field) parts.push(`Cột: ${issueFieldText(filter.field)}`);
  if (filter.code) parts.push(`Vấn đề: ${issueCodeText(filter.code)}`);
  return parts;
}

export function issuePageSummary(
  pageNumber: number,
  items: CarrierStatementValidationIssueLine[],
  hasNext: boolean
): string {
  if (items.length === 0) return `Trang ${pageNumber} · 0 dòng`;
  const firstRow = items[0].row_number;
  const lastRow = items[items.length - 1].row_number;
  const range = firstRow === lastRow ? `dòng ${firstRow}` : `dòng ${firstRow}–${lastRow}`;
  const errorLines = items.filter((item) => item.status === 'ERROR').length;
  const warningLines = items.length - errorLines;
  const tail = hasNext ? 'còn trang tiếp theo' : 'đã hết danh sách';
  return `Trang ${pageNumber} · ${items.length} dòng (${range}; ${errorLines} dòng lỗi chặn, ${warningLines} dòng cảnh báo) · ${tail}`;
}

export function issueActionGuidance(
  report: Report,
  filter: ValidationIssueFilter,
  items: CarrierStatementValidationIssueLine[]
): string {
  if (items.length === 0) {
    return isIssueFilterEmpty(filter)
      ? 'Không có dòng nào gặp vấn đề trong bảng kê này.'
      : 'Không có dòng nào khớp bộ lọc đang chọn. Xóa bộ lọc để xem toàn bộ các dòng có vấn đề.';
  }
  if (!report.promotable) {
    return 'Sửa đúng các dòng bị chặn trong tệp CSV gốc rồi tải lên bản mới; bảng kê hiện tại vẫn bị chặn đưa vào đối soát.';
  }
  return 'Các dòng này chỉ mang cảnh báo không chặn bảng kê: chỉ các kiểm tra cần dữ liệu bị thiếu mới bị bỏ qua.';
}

import type {
  ClaimEvidenceCompleteness,
  ClaimEvidenceItem,
  ClaimEvidenceSource,
} from '@shipde/contracts';
import { EVIDENCE_LABEL, formatDate } from '../claim-policies/labels';
import { formatVietnamTime } from '../exceptions/timestamp';
import type { TrackingMessage } from '../claim-tracking/tracking-view';
import type { EvidenceKind } from './evidence-api';
import { MAX_SOURCES } from './evidence-decode';

export const SOURCE_LABEL: Record<ClaimEvidenceSource['kind'], string> = {
  RETURN_ATTACHMENT: 'Ảnh tải lên khi nhận hàng hoàn',
  RETURN_RECORD: 'Phiếu nhận hàng hoàn có ảnh',
  TRACKING_EVENT: 'Sự kiện giao thành công',
  CARRIER_STATEMENT_ROW: 'Dòng bảng kê của hãng',
};

const REASON_LABEL: Record<NonNullable<ClaimEvidenceCompleteness['reason']>, string> = {
  NO_APPROVED_POLICY:
    'Chưa có chính sách khiếu nại đã duyệt cho hãng, loại khiếu nại và ngày tạo khiếu nại.',
  POLICY_CONFLICT: 'Có hai phiên bản chính sách đã duyệt cùng hiệu lực; cần xử lý chồng lấn.',
  UNSUPPORTED_CLAIM_TYPE: 'Loại khiếu nại này chưa có trong danh mục chính sách.',
  UNSUPPORTED_CARRIER: 'Hãng của vận đơn chưa có trong danh mục chính sách.',
  POLICY_UNREADABLE: 'Chính sách áp dụng có yêu cầu bằng chứng không đọc được.',
};

/** Codes ShipDe has no stored source for yet; their uploads come with the evidence package. */
const NOT_STORED = new Set<ClaimEvidenceItem['code']>([
  'PACKING_PHOTO',
  'PACKING_VIDEO',
  'INVOICE',
  'CORRESPONDENCE',
]);

const VISIBLE_ONLY = 'Chỉ tính bằng chứng bạn được phép xem.';

export interface VerdictLine {
  tone: 'ok' | 'warn' | 'info';
  title: string;
  detail: string;
}

/** The verdict at the top of the section (D14). */
export function verdictLine(completeness: ClaimEvidenceCompleteness): VerdictLine {
  const { policy, reason } = completeness;
  if (completeness.verdict === 'UNKNOWN' || !policy)
    return {
      tone: 'info',
      title: 'Chưa xác định được bằng chứng bắt buộc',
      detail: `${reason ? REASON_LABEL[reason] : ''} Danh sách dưới đây chỉ cho biết bằng chứng đang có.`,
    };
  const until = policy.effective_to ? formatDate(policy.effective_to) : 'không thời hạn';
  const applied = `Chính sách phiên bản ${policy.version}, hiệu lực ${formatDate(policy.effective_from)} – ${until}.`;
  if (completeness.verdict === 'COMPLETE')
    return {
      tone: 'ok',
      title: 'Đủ bằng chứng bắt buộc',
      detail: `${applied} ${VISIBLE_ONLY}`,
    };
  const names = completeness.missing.map((code) => EVIDENCE_LABEL[code]).join(', ');
  return {
    tone: 'warn',
    title: `Còn thiếu ${completeness.missing.length} bằng chứng bắt buộc: ${names}`,
    detail: `${applied} ${VISIBLE_ONLY}`,
  };
}

/** One source as the section lists it: kind, a short record id and the time in Vietnam time. */
export function sourceLine(source: ClaimEvidenceSource): string {
  return `${SOURCE_LABEL[source.kind]} · ${source.ref_id.slice(0, 8)} · ${formatVietnamTime(source.recorded_at)}`;
}

/** The note under an item with no source, or under a truncated one; null otherwise (D14). */
export function itemNote(item: ClaimEvidenceItem): string | null {
  if (item.truncated) return `Chỉ hiện ${MAX_SOURCES} bản ghi mới nhất; còn bản ghi khác.`;
  if (item.available) return null;
  if (NOT_STORED.has(item.code)) return 'Ship Dễ chưa lưu loại bằng chứng này.';
  return 'Chưa có bản ghi nào.';
}

/** The message of every outcome but `loaded` and `session` (D13). Server text is never used. */
export const EVIDENCE_MESSAGES: Record<
  Exclude<EvidenceKind, 'loaded' | 'session'>,
  TrackingMessage
> = {
  forbidden: {
    tone: 'risk',
    title: 'Bạn không có quyền xem bằng chứng của khiếu nại này (403)',
    detail: 'Cần quyền xác minh và gửi khiếu nại cho kho hoặc chi nhánh của vận đơn.',
    canReload: false,
  },
  'not-found': {
    tone: 'risk',
    title: 'Không tìm thấy khiếu nại (404)',
    detail: 'Khiếu nại không tồn tại hoặc nằm ngoài phạm vi bạn được giao.',
    canReload: false,
  },
  replaced: {
    tone: 'warn',
    title: 'Phiên đăng nhập đã được thay bằng một lần đăng nhập khác',
    detail: 'Tải lại trang để xem bằng chứng khiếu nại với phiên hiện tại.',
    canReload: false,
  },
  unknown: {
    tone: 'warn',
    title: 'Chưa tải được bằng chứng khiếu nại',
    detail:
      'Không có gì thay đổi. Thử tải lại; nếu lỗi lặp lại, gửi mã tra cứu cho bộ phận hỗ trợ.',
    canReload: true,
  },
};

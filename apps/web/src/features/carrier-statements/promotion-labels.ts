import type { CarrierStatementPromotedBatch, SettlementPeriod } from '@shipde/contracts';
import type { PeriodListOutcome, PromotionConflictCode, PromotionOutcome } from './promotion-api';

const VND_FORMAT = new Intl.NumberFormat('vi-VN');

export function formatBigIntVnd(amount: bigint): string {
  return `${VND_FORMAT.format(amount)} ₫`;
}

export function formatPeriodDate(isoDay: string): string {
  const [y, m, d] = isoDay.split('-');
  return y && m && d ? `${d}/${m}/${y}` : isoDay;
}

export function formatPeriodRange(
  period: Pick<SettlementPeriod, 'period_start' | 'period_end'>
): string {
  return `${formatPeriodDate(period.period_start)} – ${formatPeriodDate(period.period_end)}`;
}

export const PROMOTED_BATCH_OUTCOME: Record<
  CarrierStatementPromotedBatch['outcome'],
  { readonly label: string; readonly badge: string }
> = {
  CREATED: { label: 'Tạo mới', badge: 'badge-ok' },
  SUPERSEDED: { label: 'Thay thế bản cũ', badge: 'badge-warn' },
};

export interface StatusCopy {
  readonly tone: 'warn' | 'risk';
  readonly title: string;
  readonly detail: string;
  readonly permissions?: string;
}

/** Fixed operational copy for GET /audit-periods failures; never echoes server error text. */
export function periodListFailureCopy(
  outcome: Exclude<PeriodListOutcome, { kind: 'loaded' }>
): StatusCopy {
  switch (outcome.kind) {
    case 'session':
      return {
        tone: 'warn',
        title: 'Phiên đăng nhập đã hết hạn',
        detail: 'Đăng nhập lại để tải danh sách kỳ đối soát mở cho tài khoản hãng này.',
      };
    case 'replaced':
      return {
        tone: 'warn',
        title: 'Phiên đăng nhập đã thay đổi ở tab khác',
        detail:
          'Không gửi thêm yêu cầu từ phiên cũ. Tải lại trang để làm việc đúng cửa hàng và phiên hiện tại.',
      };
    case 'forbidden':
      return {
        tone: 'warn',
        title: 'Vai trò hiện tại không có quyền xem danh sách kỳ đối soát',
        detail:
          'Bạn cần quyền xem danh sách kỳ đối soát. Nếu có quyền nhập bảng kê đối soát, bạn vẫn có thể nhập mã kỳ đang mở của tài khoản hãng này.',
      };
    case 'invalid':
      return {
        tone: 'risk',
        title: 'Không đọc được danh sách kỳ đối soát cho tài khoản hãng này',
        detail: 'Kiểm tra lại mã tài khoản hãng của bảng kê hoặc tải lại danh sách kỳ.',
      };
    default:
      return {
        tone: 'warn',
        title: 'Chưa tải được danh sách kỳ đối soát',
        detail:
          'Máy chủ chưa trả lời đúng hợp đồng hoặc kết nối bị gián đoạn. Bấm tải lại để đọc lại danh sách kỳ đang mở.',
      };
  }
}

const CONFLICT_COPY: Record<PromotionConflictCode, StatusCopy> = {
  PERIOD_CLOSED: {
    tone: 'risk',
    title: 'Kỳ đối soát đã đóng',
    detail:
      'Kỳ đối soát vừa chọn đã chuyển sang trạng thái Đã đóng nên chưa có lô hay dòng nào được ghi. Danh sách kỳ mở đã được làm mới; hãy chọn kỳ đang mở khác hoặc nhờ người duyệt mở lại kỳ.',
  },
  ALREADY_PROMOTED: {
    tone: 'warn',
    title: 'Bảng kê này đã được chuyển vào một kỳ đối soát khác',
    detail:
      'Mỗi bản bảng kê chỉ được chuyển vào một kỳ đối soát duy nhất. Không có dữ liệu nào bị thay đổi thêm.',
  },
  IMPORT_NOT_STAGED: {
    tone: 'risk',
    title: 'Bảng kê đang bị chặn, không thể chuyển đối soát',
    detail:
      'Chỉ bảng kê ở trạng thái Đã kiểm tra, hợp lệ mới được chuyển thành lô đối soát. Không có dữ liệu nào được ghi.',
  },
  REVISION_SUPERSEDED: {
    tone: 'risk',
    title: 'Đã có bản mới hơn cập nhật ít nhất một lô trong bảng kê này',
    detail:
      'Hệ thống chặn ghi đè ngược từ bản cũ để bảo vệ số liệu đối soát. Không có lô hay dòng nào thay đổi.',
  },
  BATCH_EXISTS: {
    tone: 'risk',
    title: 'Mã lô đã được tạo thủ công trước đó',
    detail:
      'Ít nhất một mã lô trong bảng kê đã được đăng ký thủ công cho tài khoản hãng này nên không thể tự động thay thế. Toàn bộ lượt chuyển đã bị từ chối.',
  },
  BATCH_IN_OTHER_PERIOD: {
    tone: 'risk',
    title: 'Mã lô đang thuộc một kỳ đối soát khác',
    detail:
      'Ít nhất một mã lô trong bảng kê đã gắn với kỳ đối soát khác. Không có dữ liệu nào thay đổi; hãy chọn đúng kỳ đang giữ lô đó.',
  },
  BATCH_NET_NEGATIVE: {
    tone: 'risk',
    title: 'Có lô có tổng phí lớn hơn tổng COD (giá trị ròng âm)',
    detail:
      'Điều chỉnh âm chưa thuộc phạm vi hỗ trợ v1 nên toàn bộ lượt chuyển đã bị từ chối và chưa ghi dữ liệu nào.',
  },
};

const PROMOTION_FIELD_COPY: Record<string, string> = {
  'period_id:NOT_FOUND':
    'Không tìm thấy kỳ đối soát này cho đúng tài khoản hãng trong phạm vi cửa hàng của bạn. Không có dữ liệu nào thay đổi.',
  'period_id:INVALID_FORMAT': 'Mã kỳ đối soát không đúng định dạng.',
  'body:INVALID_TYPE': 'Nội dung yêu cầu chuyển bảng kê không đúng định dạng JSON.',
  'body:UNKNOWN_FIELD': 'Yêu cầu chuyển bảng kê chứa trường không được hỗ trợ.',
  'body:INVALID_JSON': 'Nội dung yêu cầu chuyển bảng kê không đọc được. Tải lại trang rồi thử lại.',
};

export function promotionFieldMessages(fields: readonly string[]): string[] {
  const known = [
    ...new Set(
      fields.flatMap((key) => (PROMOTION_FIELD_COPY[key] ? [PROMOTION_FIELD_COPY[key]] : []))
    ),
  ];
  return known.length
    ? known
    : ['Yêu cầu chuyển bảng kê không hợp lệ. Kiểm tra kỳ đối soát đã chọn rồi thử lại.'];
}

/** Fixed operational copy for POST /promotion non-success outcomes; never echoes server text. */
export function promotionFailureCopy(
  outcome: Exclude<PromotionOutcome, { kind: 'promoted' }>
): StatusCopy {
  switch (outcome.kind) {
    case 'session':
      return {
        tone: 'warn',
        title: 'Phiên đăng nhập đã hết hạn',
        detail: 'Đăng nhập lại để tiếp tục. Chưa có lô đối soát nào được ghi từ yêu cầu này.',
      };
    case 'replaced':
      return {
        tone: 'warn',
        title: 'Phiên đăng nhập đã thay đổi ở tab khác',
        detail:
          'Phiên hiện tại không còn khớp phiên khi mở trang nên yêu cầu đã dừng. Tải lại trang để làm việc đúng phiên.',
      };
    case 'forbidden':
      return {
        tone: 'risk',
        title: 'Không có quyền chuyển bảng kê thành lô đối soát (403)',
        detail:
          'Bạn cần quyền nhập bảng kê để chuyển dữ liệu. Liên hệ chủ cửa hàng để kiểm tra quyền.',
        permissions: 'reconciliation:import_settlement_bank',
      };
    case 'not-found':
      return {
        tone: 'risk',
        title: 'Không tìm thấy bảng kê trong phạm vi được cấp (404)',
        detail:
          'Bảng kê không tồn tại hoặc tài khoản hãng/kho của bảng kê nằm ngoài phạm vi hiện tại của bạn. Không có dữ liệu nào thay đổi.',
      };
    case 'too-large':
      return {
        tone: 'risk',
        title: 'Yêu cầu chuyển bảng kê vượt quá kích thước cho phép (413)',
        detail: 'Không có dữ liệu nào thay đổi. Hãy tải lại trang rồi thao tác lại.',
      };
    case 'invalid':
      return {
        tone: 'risk',
        title: 'Kỳ đối soát hoặc yêu cầu không hợp lệ (400)',
        detail: promotionFieldMessages(outcome.fields).join(' '),
      };
    case 'conflict':
      return CONFLICT_COPY[outcome.conflictCode];
    case 'identity-mismatch':
      return {
        tone: 'warn',
        title: 'Phản hồi máy chủ không khớp danh tính bảng kê hoặc kỳ đã chọn',
        detail:
          'Phản hồi không khớp đúng mã bảng kê, phiên bản hoặc kỳ đối soát bạn vừa xác nhận nên hệ thống không ghi nhận kết quả này và không tự gửi lại. Hãy kiểm tra danh sách lô đối soát trước khi thao tác tiếp.',
      };
    default:
      return {
        tone: 'warn',
        title: 'Chưa rõ kết quả chuyển bảng kê',
        detail:
          'Kết nối gián đoạn, xung đột đồng thời hoặc phản hồi máy chủ không hợp lệ. Hệ thống không tự gửi lại; bảng kê có thể đã được chuyển hoặc chưa thay đổi. Bạn có thể kiểm tra lại thủ công bằng cách gửi lại đúng cùng kỳ đối soát này.',
      };
  }
}

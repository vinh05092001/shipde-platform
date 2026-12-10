import type { CreateFailure, Refusal } from './pickup-create-api';

/** D18: a fixed title and next step per failure; the server's own text is never shown. */
export const CREATE_FAILURE_TEXT: Record<CreateFailure, [string, string]> = {
  expired: ['Phiên đăng nhập đã hết hạn', 'Hãy đăng nhập lại rồi gửi lại cùng yêu cầu.'],
  forbidden: [
    'Bạn không có quyền yêu cầu lấy hàng (403)',
    'Cần quyền in/bàn giao vận đơn trên kho và tài khoản hãng của các vận đơn. Liên hệ chủ cửa hàng để được cấp quyền.',
  ],
  not_found: [
    'Không tìm thấy vận đơn',
    'Có vận đơn không tồn tại, không thuộc cửa hàng hiện tại hoặc nằm ngoài kho, tài khoản hãng bạn được xem. Kiểm tra lại danh sách vận đơn.',
  ],
  invalid: ['Yêu cầu chưa hợp lệ', 'Sửa các mục dưới đây rồi gửi lại. Chưa có gì được ghi nhận.'],
  not_allowed: [
    'Có vận đơn không thể yêu cầu lấy hàng',
    'Bỏ các vận đơn dưới đây khỏi danh sách rồi gửi lại. Chưa có gì được ghi nhận.',
  ],
  already_requested: [
    'Vận đơn vừa được đặt vào một yêu cầu khác',
    'Mở danh sách yêu cầu lấy hàng trong ngày để xem, rồi chọn lại vận đơn.',
  ],
  idempotency_conflict: [
    'Yêu cầu trước đó khác yêu cầu này',
    'Tải lại trang rồi gửi lại. Chưa có gì mới được ghi nhận.',
  ],
  unavailable: [
    'Chưa nhận được kết quả',
    'Không chắc Ship Dễ đã ghi nhận. Bấm Gửi lại với cùng vận đơn, ngày và ca: yêu cầu đã ghi nhận sẽ được trả lại, không đặt hai lần.',
  ],
};

const FIELD_TEXT: Record<string, string> = {
  MIXED_CARRIER_ACCOUNT: 'Các vận đơn phải cùng một tài khoản hãng.',
  MIXED_WAREHOUSE: 'Các vận đơn phải cùng một kho lấy hàng.',
  OUT_OF_RANGE: 'Ngày lấy hàng phải từ hôm nay đến 6 ngày tới.',
  WINDOW_PASSED: 'Ca lấy hàng này đã kết thúc. Chọn ca hoặc ngày sau.',
  ALREADY_REQUESTED: 'đã có yêu cầu lấy hàng đang mở',
  NOT_AWAITING_PICKUP: 'không còn chờ lấy hàng',
};
const INDEXED = /^shipment_ids\[(\d{1,3})\]$/;

/**
 * D18: one fixed sentence per refused field. A shipment refusal names its one-based position in the submitted
 * list; an unknown code or field gets a generic sentence, never the server's text.
 */
export function refusalLines(refusals: Refusal[], sentIds: string[]): string[] {
  return refusals.map(({ field, code }) => {
    const index = INDEXED.exec(field)?.[1];
    if (index !== undefined && sentIds[Number(index)]) {
      return (
        'Vận đơn số ' +
        (Number(index) + 1) +
        ': ' +
        (FIELD_TEXT[code] ?? 'không thể yêu cầu lấy hàng') +
        '.'
      );
    }
    return FIELD_TEXT[code] ?? 'Có thông tin chưa hợp lệ. Kiểm tra lại vận đơn, ngày và ca.';
  });
}

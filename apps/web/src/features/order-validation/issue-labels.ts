import { COD, PARCEL, RECIPIENT } from '@/features/orders/source-order/form-model';

const ISSUE_CODE_LABELS: Record<string, string> = {
  REQUIRED: 'Thiếu thông tin bắt buộc',
  INVALID: 'Giá trị không hợp lệ',
  NOT_FOUND: 'Không tìm thấy kho/chi nhánh đang hoạt động',
  PROHIBITED_GOODS_ACK_REQUIRED: 'Chưa xác nhận cam kết không gửi hàng cấm',
  DUPLICATE_ORDER_CODE: 'Mã đơn hàng đã tồn tại trong cửa hàng',
  CONFIRMATION_REQUIRED: 'Cần xác nhận địa chỉ chuẩn hóa',
  NOT_A_CANDIDATE: 'Địa chỉ không khớp danh sách ứng viên chuẩn hóa',
  REFERENCE_CHANGED: 'Bộ dữ liệu địa chính đã thay đổi — cần chuẩn hóa lại',
  DIMENSIONS_MISSING: 'Chưa nhập kích thước kiện hàng (có thể ảnh hưởng cước quy đổi)',
  POSSIBLE_DUPLICATE: 'Cảnh báo có đơn gần giống (cùng SĐT nhận & COD trong 24 giờ qua)',
};

export function labelForIssueCode(code: string): string {
  return Object.hasOwn(ISSUE_CODE_LABELS, code)
    ? ISSUE_CODE_LABELS[code]
    : 'Cần kiểm tra lại thông tin';
}

const FIELD_LABELS = new Map<string, string>([
  ...[...RECIPIENT, ...PARCEL, COD].map(({ path, label }): [string, string] => [path, label]),
  ['body', 'Thông tin đơn hàng'],
  ['source_order_code', 'Mã đơn hàng nguồn'],
  ['warehouse_id', 'Kho gửi'],
  ['branch_id', 'Chi nhánh'],
  ['recipient', 'Người nhận'],
  ['address', 'Địa chỉ người nhận'],
  ['address.canonical', 'Địa chỉ chuẩn hóa'],
  ['address.canonical.reference_version', 'Phiên bản địa chỉ chuẩn hóa'],
  ['address.canonical.province_code', 'Tỉnh/thành phố chuẩn hóa'],
  ['address.canonical.district_code', 'Quận/huyện chuẩn hóa'],
  ['address.canonical.ward_code', 'Phường/xã chuẩn hóa'],
  ['items', 'Danh sách sản phẩm'],
  ['items[]', 'Sản phẩm'],
  ['items[].name', 'Tên sản phẩm'],
  ['items[].sku', 'Mã sản phẩm'],
  ['items[].quantity', 'Số lượng'],
  ['parcels', 'Danh sách kiện hàng'],
  ['parcels[0]', 'Kiện hàng'],
  ['fee_payer', 'Bên trả phí vận chuyển'],
  ['note', 'Ghi chú'],
  ['prohibited_goods_acknowledged', 'Cam kết không gửi hàng cấm'],
]);

export function labelForIssueField(field: string): string {
  const path = field.replace(/^items\[\d+\]/, 'items[]');
  return FIELD_LABELS.get(path) ?? 'Thông tin đơn hàng';
}

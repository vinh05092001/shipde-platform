import type { components } from '@shipde/contracts';

const fieldLabels: Record<components['schemas']['SourceOrderImportIssue']['field'], string> = {
  source_order_id: 'Mã đơn nguồn',
  expected_cod_vnd: 'Tiền thu hộ dự kiến (đ)',
  carrier_code: 'Hãng vận chuyển',
  waybill: 'Mã vận đơn',
  delivery_status: 'Trạng thái giao hàng',
  status_as_of: 'Thời điểm cập nhật trạng thái',
  created_on: 'Ngày tạo đơn',
  delivered_on: 'Ngày giao hàng',
  declared_weight_g: 'Khối lượng khai báo (g)',
  declared_value_vnd: 'Giá trị khai báo (đ)',
  fee_payer: 'Bên trả phí',
  row: 'Cả dòng',
};

export function sourceOrderFieldLabel(code: string): string | undefined {
  return Object.hasOwn(fieldLabels, code)
    ? fieldLabels[code as keyof typeof fieldLabels]
    : undefined;
}

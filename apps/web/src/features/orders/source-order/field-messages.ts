/**
 * Client-owned Vietnamese messages for API field errors. The API names the field and a code; the
 * text shown is chosen here from the field path, so server wording never reaches the screen.
 * The rules quoted mirror A1 validation (order-input.ts).
 */
const RULES: [RegExp, string][] = [
  [/^source_order_code$/, 'Tối đa 64 ký tự, bắt đầu bằng chữ hoặc số; chỉ dùng chữ, số và . _ - /'],
  [/^warehouse_id$/, 'Chọn một kho gửi trong danh sách.'],
  [/^recipient\.name$/, 'Bắt buộc nhập, tối đa 255 ký tự.'],
  [/^recipient\.phone$/, 'Số điện thoại bắt đầu bằng 0 hoặc +84, theo sau là 9 đến 10 chữ số.'],
  [/^address\.line1$/, 'Bắt buộc nhập, tối đa 500 ký tự.'],
  [/^address\.(?:ward|district|province)$/, 'Bắt buộc nhập, tối đa 128 ký tự.'],
  [/^items$/, 'Cần từ 1 đến 50 dòng hàng.'],
  [/^items\[\d+\]\.name$/, 'Bắt buộc nhập, tối đa 255 ký tự.'],
  [/^items\[\d+\]\.sku$/, 'Tối đa 64 ký tự.'],
  [/^items\[\d+\]\.quantity$/, 'Nhập số nguyên từ 1 đến 9.999.'],
  [/^parcels\[0\]$/, 'Nhập đủ dài, rộng, cao hoặc bỏ trống cả ba.'],
  [/^parcels\[0\]\.weight_gram$/, 'Nhập số nguyên từ 1 đến 1.000.000 gram.'],
  [/^parcels\[0\]\.(?:length|width|height)_cm$/, 'Nhập số nguyên từ 1 đến 1.000 cm.'],
  [/^(?:parcels\[0\]\.declared_value_vnd|expected_cod_vnd)$/, 'Nhập số tiền VND nguyên, không âm.'],
  [/^fee_payer$/, 'Chọn bên trả phí.'],
  [/^note$/, 'Tối đa 500 ký tự.'],
];

export function fieldMessage(path: string): string {
  return RULES.find(([pattern]) => pattern.test(path))?.[1] ?? 'Giá trị không hợp lệ.';
}

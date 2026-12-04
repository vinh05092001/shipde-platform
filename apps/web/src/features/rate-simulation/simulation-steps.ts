import type { RateCalculation, RateVersion } from '@shipde/contracts';
import type { RateSimulation } from './simulation-api';

const number = new Intl.NumberFormat('vi-VN', { maximumFractionDigits: 2 });
export const grams = (value: number) => `${number.format(value)} g`;
export const vnd = (value: number) => `${number.format(value)} đ`;

const ROUNDING_LABEL: Record<RateVersion['vat_rounding'], string> = {
  HALF_UP: 'làm tròn nửa lên',
  UP: 'làm tròn lên',
  DOWN: 'làm tròn xuống',
};

/** Why the parcel was not priced; no amount is ever shown with it (A1 D3, D16). */
export const INCOMPLETE_TEXT: Record<NonNullable<RateCalculation['incomplete_reason']>, string> = {
  ZONE_NOT_PRICED: 'Phiên bản này không có giá cho vùng đã chọn.',
  ABOVE_LAST_BRACKET:
    'Cân nặng làm tròn vượt khung giá cuối và phiên bản không có bước giá vượt khung.',
  AMOUNT_OUT_OF_RANGE: 'Số tiền vượt giới hạn tính chính xác.',
};

/** The VAT terms of the version used, in words: rate, on top or included, rounding. */
export function vatTerms(version: RateVersion): string {
  const where = version.prices_include_vat ? 'đã gồm trong giá' : 'cộng thêm vào giá';
  const rate = number.format(version.vat_rate_bps / 100);
  return `${rate}% ${where}, ${ROUNDING_LABEL[version.vat_rounding]}`;
}

export interface StepRow {
  key: string;
  label: string;
  value: string;
}

function volumetricText({ input, calculation, rate_version }: RateSimulation): string {
  const { volumetric_g } = calculation;
  if (volumetric_g !== null)
    return `${grams(volumetric_g)} (dài × rộng × cao × 1.000 / ${number.format(
      rate_version.volumetric_divisor ?? 0
    )})`;
  if (rate_version.volumetric_divisor === null)
    return 'Không tính: phiên bản không có hệ số quy đổi.';
  return input.dimensions_cm === null ? 'Không tính: chưa nhập kích thước.' : 'Không tính.';
}

/** Every calculation step of the A1 answer in order, so the total can be checked by hand (D16). */
export function stepRows(simulation: RateSimulation): StepRow[] {
  const { input, calculation: c, rate_version: version } = simulation;
  const rows: StepRow[] = [
    { key: 'actual', label: 'Cân nặng thực tế', value: grams(input.actual_weight_g) },
    { key: 'volumetric', label: 'Cân nặng quy đổi', value: volumetricText(simulation) },
    { key: 'chargeable', label: 'Cân nặng tính cước', value: grams(c.chargeable_g) },
    {
      key: 'rounded',
      label: 'Cân nặng làm tròn',
      value: `${grams(c.rounded_g)} (bước ${grams(version.weight_rounding_step_g)})`,
    },
    {
      key: 'bracket',
      label: 'Khung giá áp dụng',
      value: c.bracket
        ? `Đến ${grams(c.bracket.up_to_g)}: ${vnd(c.bracket.fee_vnd)}`
        : 'Không có khung giá phù hợp.',
    },
    {
      key: 'extra',
      label: 'Bước vượt khung',
      value: c.extra_steps
        ? `${number.format(c.extra_steps.count)} × ${grams(c.extra_steps.step_g)}, mỗi bước ${vnd(
            c.extra_steps.fee_vnd
          )}`
        : 'Không có.',
    },
  ];
  if (c.outcome !== 'CALCULATED') return rows;
  const amount = (value: number | null) => (value === null ? '' : vnd(value));
  return rows.concat([
    { key: 'fee', label: 'Cước theo biểu giá', value: amount(c.fee_vnd) },
    { key: 'pre_tax', label: 'Trước VAT', value: amount(c.pre_tax_vnd) },
    { key: 'vat', label: `VAT (${vatTerms(version)})`, value: amount(c.vat_vnd) },
    { key: 'total', label: 'Tổng cộng', value: amount(c.total_vnd) },
  ]);
}

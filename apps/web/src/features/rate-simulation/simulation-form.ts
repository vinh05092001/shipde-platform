import type { RateSimulationInput } from '@shipde/contracts';
import { versionIdOf } from '@/features/rate-versions/rate-versions-api';

type Zone = RateSimulationInput['zone'];

export const ZONES: readonly Zone[] = [
  'INTRA_PROVINCE',
  'INTRA_REGION',
  'ADJACENT_REGION',
  'INTER_REGION',
  'SPECIAL',
];

export const ZONE_LABEL: Record<Zone, string> = {
  INTRA_PROVINCE: 'Nội tỉnh',
  INTRA_REGION: 'Nội vùng',
  ADJACENT_REGION: 'Vùng lân cận',
  INTER_REGION: 'Liên vùng',
  SPECIAL: 'Vùng đặc biệt',
};

/** The simulator form as typed: every field is the raw text of its input. */
export interface SimulationForm {
  id: string;
  zone: string;
  weight: string;
  length: string;
  width: string;
  height: string;
}

export type FormField = keyof SimulationForm;

/** One checked example: the version id and the A1 simulation input, nothing else (D14). */
export interface SimulationQuery {
  id: string;
  input: RateSimulationInput;
}

export type FormCheck =
  | { ok: true; query: SimulationQuery }
  | { ok: false; field: FormField; message: string };

export const EMPTY_FORM: SimulationForm = {
  id: '',
  zone: '',
  weight: '',
  length: '',
  width: '',
  height: '',
};

const SIDES = ['length', 'width', 'height'] as const;
const SIDE_LABEL = { length: 'Chiều dài', width: 'Chiều rộng', height: 'Chiều cao' };
/** A plain decimal integer: no sign, exponent, decimal point or leading zero (A1 D5). */
const PLAIN_INTEGER = /^(0|[1-9][0-9]{0,9})$/;

function integerIn(text: string, min: number, max: number): number | null {
  const value = text.trim();
  if (!PLAIN_INTEGER.test(value)) return null;
  const number = Number(value);
  return number >= min && number <= max ? number : null;
}

const fail = (field: FormField, message: string): FormCheck => ({ ok: false, field, message });

/** The A1 D4/D5 rules in the browser: an invalid form names its first bad field and sends nothing. */
export function checkSimulationForm(form: SimulationForm): FormCheck {
  const id = versionIdOf(form.id);
  if (!id)
    return fail('id', 'Mã phiên bản gồm 36 ký tự dạng xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx.');
  const zone = ZONES.find((z) => z === form.zone);
  if (!zone) return fail('zone', 'Hãy chọn vùng giá.');
  const weight = integerIn(form.weight, 0, 1_000_000);
  if (weight === null)
    return fail('weight', 'Cân nặng thực tế là số nguyên gam từ 0 đến 1.000.000.');
  const filled = SIDES.filter((side) => form[side].trim() !== '');
  if (filled.length === 0)
    return {
      ok: true,
      query: { id, input: { zone, actual_weight_g: weight, dimensions_cm: null } },
    };
  const missing = SIDES.find((side) => form[side].trim() === '');
  if (missing) return fail(missing, 'Nhập đủ cả ba cạnh dài, rộng, cao, hoặc để trống cả ba.');
  const sides: Record<(typeof SIDES)[number], number> = { length: 0, width: 0, height: 0 };
  for (const side of SIDES) {
    const value = integerIn(form[side], 1, 1000);
    if (value === null)
      return fail(side, `${SIDE_LABEL[side]} là số nguyên xăng-ti-mét từ 1 đến 1.000.`);
    sides[side] = value;
  }
  return {
    ok: true,
    query: { id, input: { zone, actual_weight_g: weight, dimensions_cm: sides } },
  };
}

/** The checked example as URL parameters: the page link and the A1 query use the same keys. */
export function queryParams({ id, input }: SimulationQuery): URLSearchParams {
  const params = new URLSearchParams({
    id,
    zone: input.zone,
    actual_weight_g: String(input.actual_weight_g),
  });
  if (input.dimensions_cm) {
    params.set('length_cm', String(input.dimensions_cm.length));
    params.set('width_cm', String(input.dimensions_cm.width));
    params.set('height_cm', String(input.dimensions_cm.height));
  }
  return params;
}

/** The A1 route's query: the example only; the id is the path (D14). */
export function simulationSearch(query: SimulationQuery): string {
  const params = queryParams(query);
  params.delete('id');
  return params.toString();
}

/** The form a page link carries (`?id=&zone=&actual_weight_g=` and the sides). */
export function formFromSearch(search: string): SimulationForm {
  const params = new URLSearchParams(search);
  const text = (key: string) => params.get(key) ?? '';
  return {
    id: text('id'),
    zone: text('zone'),
    weight: text('actual_weight_g'),
    length: text('length_cm'),
    width: text('width_cm'),
    height: text('height_cm'),
  };
}

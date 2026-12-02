import { REFERENCE_UNITS, type UnitLevel } from '../addresses/reference-units';
import { GOODS_CATEGORIES, type GoodsCategory } from './eligibility-rules';

export interface Endpoint {
  province_code: string;
  district_code: string | null;
  ward_code: string | null;
}

export interface ServiceabilityInput {
  origin: Endpoint;
  destination: Endpoint;
  parcel: { weight_g: number; dimensions_cm: [number, number, number] | null };
  cod_amount_vnd: number;
  /** Sorted and unique, so equal declarations give equal results and hashes. */
  goods_categories: GoodsCategory[];
}

export interface FieldError {
  field: string;
  code:
    | 'INVALID_TYPE'
    | 'UNKNOWN_FIELD'
    | 'REQUIRED'
    | 'INVALID_FORMAT'
    | 'OUT_OF_RANGE'
    | 'NOT_FOUND'
    | 'INVALID';
  message: string;
}

/** The check route as Express matches it, read by its own JSON reader (`body-parsers.ts`). */
export const SERVICEABILITY_PATH = /^\/api\/v1\/shipping-options\/serviceability\/?$/i;
/** A full check body is well under 1 KiB. */
export const SERVICEABILITY_BODY_LIMIT = 16 * 1024;

/** Canonical GSO codes as returned by the address preview (FEAT-ADR-01). */
const CODE_FORMAT = { province_code: /^\d{2}$/, district_code: /^\d{3}$/, ward_code: /^\d{5}$/ };
const DIMENSIONS = ['length_cm', 'width_cm', 'height_cm'] as const;
const MAX_WEIGHT_G = 1_000_000;
const MAX_SIDE_CM = 1_000;
const MAX_COD_VND = 1_000_000_000;
const GOODS = new Set<string>(GOODS_CATEGORIES);
/** The FEAT-ADR-01 reference the preview returns codes from; its data is not copied here. */
const UNITS = new Map(REFERENCE_UNITS.map((unit) => [unit.code, unit]));

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
/** Own properties only, so nothing inherited from the prototype is read as input. */
const own = (o: Record<string, unknown>, key: string) =>
  Object.hasOwn(o, key) ? o[key] : undefined;

/** Reports one entry without names: a client-supplied property name is never echoed. */
function unknownKeys(obj: Record<string, unknown>, allowed: readonly string[], field: string) {
  return Object.keys(obj).some((k) => !allowed.includes(k))
    ? [{ field, code: 'UNKNOWN_FIELD' as const, message: 'Object has unaccepted fields' }]
    : [];
}

function integer(raw: unknown, field: string, min: number, max: number, errors: FieldError[]) {
  if (raw === undefined) errors.push({ field, code: 'REQUIRED', message: 'Required' });
  else if (typeof raw !== 'number' || !Number.isSafeInteger(raw))
    errors.push({ field, code: 'INVALID_TYPE', message: 'Must be an integer' });
  else if (raw < min || raw > max)
    errors.push({ field, code: 'OUT_OF_RANGE', message: `Must be between ${min} and ${max}` });
  else return raw;
  return 0;
}

function endpoint(raw: unknown, field: string, errors: FieldError[]): Endpoint {
  const out: Endpoint = { province_code: '', district_code: null, ward_code: null };
  if (!isObject(raw)) {
    errors.push({
      field,
      code: raw === undefined ? 'REQUIRED' : 'INVALID_TYPE',
      message: 'Object',
    });
    return out;
  }
  errors.push(...unknownKeys(raw, Object.keys(CODE_FORMAT), field));
  const before = errors.length;
  for (const [key, format] of Object.entries(CODE_FORMAT) as [keyof Endpoint, RegExp][]) {
    const value = own(raw, key);
    const name = `${field}.${key}`;
    if (value === undefined) {
      if (key === 'province_code')
        errors.push({ field: name, code: 'REQUIRED', message: 'Required' });
    } else if (typeof value !== 'string')
      errors.push({ field: name, code: 'INVALID_TYPE', message: 'Must be a string' });
    else if (!format.test(value))
      errors.push({ field: name, code: 'INVALID_FORMAT', message: 'Not a canonical code' });
    else out[key] = value;
  }
  // Only well-formed codes are looked up, so one bad code gives one error.
  if (errors.length === before) consistent(out, field, errors);
  return out;
}

/**
 * Each code must name a reference unit of its level, and the district must sit in the province
 * and the ward in the district (or, without a district, anywhere in the province).
 */
function consistent(out: Endpoint, field: string, errors: FieldError[]) {
  const unit = (code: string, level: UnitLevel) => {
    const found = UNITS.get(code);
    return found?.level === level ? found : undefined;
  };
  const fail = (key: keyof Endpoint, code: 'NOT_FOUND' | 'INVALID', message: string) =>
    errors.push({ field: `${field}.${key}`, code, message });
  if (!unit(out.province_code, 'PROVINCE')) return fail('province_code', 'NOT_FOUND', 'Unknown');
  if (out.district_code) {
    const district = unit(out.district_code, 'DISTRICT');
    if (!district) fail('district_code', 'NOT_FOUND', 'Unknown');
    else if (district.parent !== out.province_code)
      fail('district_code', 'INVALID', 'Not in the province');
  }
  if (out.ward_code) {
    const ward = unit(out.ward_code, 'WARD');
    const parent = ward?.parent ?? '';
    const inside = out.district_code
      ? parent === out.district_code
      : parent === out.province_code || UNITS.get(parent)?.parent === out.province_code;
    if (!ward) fail('ward_code', 'NOT_FOUND', 'Unknown');
    else if (!inside) fail('ward_code', 'INVALID', 'Not in the district or province');
  }
}

function parcel(raw: unknown, errors: FieldError[]): ServiceabilityInput['parcel'] {
  if (!isObject(raw)) {
    const code = raw === undefined ? 'REQUIRED' : 'INVALID_TYPE';
    errors.push({ field: 'parcel', code, message: 'Object' });
    return { weight_g: 0, dimensions_cm: null };
  }
  errors.push(...unknownKeys(raw, ['weight_g', ...DIMENSIONS], 'parcel'));
  const weight_g = integer(own(raw, 'weight_g'), 'parcel.weight_g', 1, MAX_WEIGHT_G, errors);
  const given = DIMENSIONS.filter((k) => Object.hasOwn(raw, k));
  if (!given.length) return { weight_g, dimensions_cm: null };
  const sides = DIMENSIONS.map((k) => integer(own(raw, k), `parcel.${k}`, 1, MAX_SIDE_CM, errors));
  return { weight_g, dimensions_cm: [sides[0], sides[1], sides[2]] };
}

function goods(raw: unknown, errors: FieldError[]): GoodsCategory[] {
  const field = 'goods_categories';
  if (raw === undefined) errors.push({ field, code: 'REQUIRED', message: 'Required' });
  else if (!Array.isArray(raw) || raw.length < 1 || raw.length > GOODS.size)
    errors.push({ field, code: 'INVALID_TYPE', message: 'A non-empty list of categories' });
  else if (raw.some((v) => typeof v !== 'string' || !GOODS.has(v)))
    errors.push({ field, code: 'INVALID_FORMAT', message: 'Unknown goods category' });
  else return [...new Set(raw as GoodsCategory[])].sort();
  return [];
}

/** Pure validation of the check body; error entries never echo submitted values. */
export function parseServiceabilityInput(
  raw: unknown
): { input: ServiceabilityInput; fields?: never } | { input?: never; fields: FieldError[] } {
  if (!isObject(raw))
    return { fields: [{ field: 'body', code: 'INVALID_TYPE', message: 'Body must be an object' }] };
  const fields: FieldError[] = [];
  const top = ['origin', 'destination', 'parcel', 'cod_amount_vnd', 'goods_categories'];
  fields.push(...unknownKeys(raw, top, 'body'));
  const input: ServiceabilityInput = {
    origin: endpoint(own(raw, 'origin'), 'origin', fields),
    destination: endpoint(own(raw, 'destination'), 'destination', fields),
    parcel: parcel(own(raw, 'parcel'), fields),
    cod_amount_vnd: integer(own(raw, 'cod_amount_vnd'), 'cod_amount_vnd', 0, MAX_COD_VND, fields),
    goods_categories: goods(own(raw, 'goods_categories'), fields),
  };
  return fields.length ? { fields } : { input };
}

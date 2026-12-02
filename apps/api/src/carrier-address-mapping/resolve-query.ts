import { CarrierCode } from '@shipde/contracts';
import type { CanonicalFieldError } from '../auth/auth.service';

export type AddressLevel = 'PROVINCE' | 'DISTRICT' | 'WARD';

export interface ResolveQuery {
  carrierCode: CarrierCode;
  province: string;
  district: string | null;
  ward: string | null;
  /** Instant the effective mapping version is selected for. */
  at: Date;
}

/** GSO administrative codes are digit strings; leading zeros are significant ("01"). */
const CODE = /^[0-9]{1,10}$/;
/** ISO 8601 instant with an explicit zone, so the selected version never depends on server TZ. */
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,9})?)?(Z|[+-]\d{2}:\d{2})$/;
const KNOWN = new Set(['carrier_code', 'province_code', 'district_code', 'ward_code', 'at']);
const CARRIERS = new Set<string>(Object.values(CarrierCode));

const fieldError = (field: string, code: string, message: string): CanonicalFieldError => ({
  field,
  code,
  message,
});

/**
 * Validates the resolve query (D5). Errors name the field and reason only; submitted values and
 * unknown parameter names are never echoed.
 */
export function parseResolveQuery(
  query: Record<string, unknown>,
  now: Date
):
  | { query: ResolveQuery; fields?: undefined }
  | { query?: undefined; fields: CanonicalFieldError[] } {
  const fields: CanonicalFieldError[] = [];
  if (Object.keys(query).some((key) => !KNOWN.has(key))) {
    fields.push(fieldError('query', 'UNKNOWN_FIELD', 'Tham số không được hỗ trợ'));
  }
  const read = (name: string, required: boolean, valid: (v: string) => boolean): string | null => {
    const value = query[name];
    if (value === undefined) {
      if (required) fields.push(fieldError(name, 'REQUIRED', 'Thiếu tham số bắt buộc'));
      return null;
    }
    if (typeof value !== 'string') {
      fields.push(fieldError(name, 'INVALID_TYPE', 'Tham số phải là một giá trị đơn'));
      return null;
    }
    if (!valid(value)) {
      fields.push(fieldError(name, 'INVALID_FORMAT', 'Giá trị không đúng định dạng'));
      return null;
    }
    return value;
  };
  const carrier = read('carrier_code', true, (v) => CARRIERS.has(v));
  const province = read('province_code', true, (v) => CODE.test(v));
  const district = read('district_code', false, (v) => CODE.test(v));
  const ward = read('ward_code', false, (v) => CODE.test(v));
  const at = read('at', false, (v) => INSTANT.test(v) && !Number.isNaN(Date.parse(v)));
  if (fields.length > 0 || carrier === null || province === null) return { fields };
  return {
    query: {
      carrierCode: carrier as CarrierCode,
      province,
      district,
      ward,
      at: at === null ? now : new Date(at),
    },
  };
}

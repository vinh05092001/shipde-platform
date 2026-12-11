import { CanonicalApiException } from '../auth/auth.service';
import { uuid } from '../carrier-accounts/carrier-account-input';

export const MAX_ACCOUNTS = 25;
export const CODE = /^[A-Za-z0-9_-]{1,32}$/;
const MAX_VND = 1_000_000_000_000;
const ADDRESS = ['province_code', 'district_code', 'ward_code', 'street_line'] as const;
const PARCEL = ['weight_gram', 'length_cm', 'width_cm', 'height_cm', 'declared_value_vnd'];
const BODY = ['origin', 'destination', 'parcel', 'cod_amount_vnd', 'service_codes', 'account_ids'];

/** Field names only: submitted values never enter the error. */
export function invalid(field: string, code = 'INVALID_VALUE'): never {
  throw new CanonicalApiException(
    400,
    'VALIDATION_ERROR',
    'Dữ liệu báo giá không hợp lệ',
    false,
    undefined,
    [{ field, code, message: 'Kiểm tra trường này' }]
  );
}

function record(value: unknown, fields: readonly string[], name: string) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid(name, 'REQUIRED');
  if (Object.keys(value).some((key) => !fields.includes(key))) invalid(name);
  return value as Record<string, unknown>;
}

function int(value: unknown, field: string, min: number, max: number) {
  if (!Number.isSafeInteger(value) || (value as number) < min || (value as number) > max)
    invalid(field);
  return value as number;
}

function address(value: unknown, name: string) {
  const a = record(value, ADDRESS, name);
  for (const key of ['province_code', 'district_code', 'ward_code'] as const) {
    if (key === 'district_code' && a[key] === null) continue;
    if (typeof a[key] !== 'string' || !CODE.test(a[key])) invalid(`${name}.${key}`);
  }
  let street_line: string | undefined;
  if (a.street_line !== undefined) {
    if (
      typeof a.street_line !== 'string' ||
      !a.street_line.trim() ||
      a.street_line.length > 512 ||
      /\p{Cc}/u.test(a.street_line)
    )
      invalid(`${name}.street_line`);
    street_line = a.street_line.trim();
  }
  return {
    province_code: a.province_code as string,
    district_code: a.district_code as string | null,
    ward_code: a.ward_code as string,
    ...(street_line === undefined ? {} : { street_line }),
  };
}

/** Dimensions are optional but all-or-none, so a volumetric weight is never half-specified. */
function parcel(value: unknown) {
  const p = record(value, PARCEL, 'parcel');
  const dims = ['length_cm', 'width_cm', 'height_cm'].map((k) =>
    p[k] === undefined ? null : int(p[k], `parcel.${k}`, 1, 1000)
  );
  if (dims.some((d) => d === null) && dims.some((d) => d !== null)) invalid('parcel.length_cm');
  return {
    weight_gram: int(p.weight_gram, 'parcel.weight_gram', 1, 1_000_000),
    length_cm: dims[0],
    width_cm: dims[1],
    height_cm: dims[2],
    declared_value_vnd: int(p.declared_value_vnd, 'parcel.declared_value_vnd', 0, MAX_VND),
  };
}

function list(value: unknown, field: string, max: number, test: RegExp) {
  if (value === undefined) return null;
  if (!Array.isArray(value) || !value.length || value.length > max) invalid(field);
  if (value.some((v) => typeof v !== 'string' || !test.test(v))) invalid(field);
  return [...new Set(value as string[])];
}

/** POST /shipping-options/live-quotes body: canonical codes, integer VND, optional filters. */
export function liveQuoteInput(body: unknown) {
  const b = record(body, BODY, 'body');
  const accounts = list(b.account_ids, 'account_ids', MAX_ACCOUNTS, uuid);
  return {
    origin: address(b.origin, 'origin'),
    destination: address(b.destination, 'destination'),
    parcel: parcel(b.parcel),
    cod_amount_vnd: int(b.cod_amount_vnd, 'cod_amount_vnd', 0, MAX_VND),
    service_codes: list(b.service_codes, 'service_codes', 20, CODE),
    account_ids: accounts && accounts.map((id) => id.toLowerCase()),
  };
}

export type LiveQuoteRequest = ReturnType<typeof liveQuoteInput>;

import { CanonicalApiException, type CanonicalFieldError } from '../auth/auth.service';
import { normalizeAddress, type AddressCandidate } from './normalize';
import { isDeadlockOrSerializationError } from '../rbac/rbac.service';
import type { ReferenceHolder, ReferenceSet, ReferenceWriter } from './reference-store';
import { REFERENCE_VERSION } from './reference-units';

/** The candidate a user confirmed in the picker (FEAT-ADR-01 D12.1), as sent on save. */
export interface CanonicalChoice {
  reference_version: string;
  province_code: string;
  district_code: string | null;
  ward_code: string | null;
}

/** Columns written on save. All null when nothing canonical may be stored (D12.3, D12.4). */
export interface CanonicalCodes {
  reference_version: string | null;
  province_code: string | null;
  district_code: string | null;
  ward_code: string | null;
}

export interface AddressText {
  province: string;
  district: string | null;
  ward: string | null;
}

const KEYS = ['reference_version', 'province_code', 'district_code', 'ward_code'];
/** Same shape as the reference unit codes and the DB CHECKs. */
const CODE = /^[0-9]{2,5}$/;
const LABEL = /^[\x21-\x7e]{1,64}$/;

export const NO_CODES: CanonicalCodes = Object.freeze({
  reference_version: null,
  province_code: null,
  district_code: null,
  ward_code: null,
});

/**
 * Reads an optional confirmed choice. Absent means "no choice"; an explicit null means the same only
 * where the request schema allows it (`nullable`: the warehouse bodies). The order address schema
 * does not, so there null is a field error (D12.1). Field errors never carry a submitted value or an
 * unknown key name.
 */
export function parseCanonicalChoice(
  value: unknown,
  field: string,
  nullable = false
): { choice: CanonicalChoice | null; errors: CanonicalFieldError[] } {
  const bad = (code: string, at = field) => ({
    choice: null,
    errors: [{ field: at, code, message: 'Địa chỉ đã xác nhận không hợp lệ' }],
  });
  if (value === undefined) return { choice: null, errors: [] };
  if (value === null) return nullable ? { choice: null, errors: [] } : bad('INVALID');
  if (typeof value !== 'object' || Array.isArray(value)) return bad('INVALID');
  const body = value as Record<string, unknown>;
  if (Object.keys(body).some((key) => !KEYS.includes(key))) return bad('UNKNOWN_FIELD');
  const { reference_version, province_code } = body;
  const district_code = body.district_code ?? null;
  const ward_code = body.ward_code ?? null;
  if (typeof reference_version !== 'string' || !LABEL.test(reference_version))
    return bad('INVALID', `${field}.reference_version`);
  if (typeof province_code !== 'string' || !CODE.test(province_code))
    return bad('INVALID', `${field}.province_code`);
  for (const [key, code] of [
    ['district_code', district_code],
    ['ward_code', ward_code],
  ] as const) {
    if (code !== null && (typeof code !== 'string' || !CODE.test(code)))
      return bad('INVALID', `${field}.${key}`);
  }
  return {
    choice: {
      reference_version,
      province_code,
      district_code: district_code as string | null,
      ward_code: ward_code as string | null,
    },
    errors: [],
  };
}

const twoTier = new WeakMap<ReferenceSet['units'], boolean>();

/** A release without districts (D11.9) matches province and ward only; the district text is kept. */
function hasDistricts(set: ReferenceSet): boolean {
  let known = twoTier.get(set.units);
  if (known === undefined) {
    known = set.units.some((unit) => unit.level === 'DISTRICT');
    twoTier.set(set.units, known);
  }
  return known;
}

const same = (c: AddressCandidate, choice: CanonicalChoice) =>
  c.province.code === choice.province_code &&
  (c.district?.code ?? null) === choice.district_code &&
  (c.ward?.code ?? null) === choice.ward_code;

function refuse(field: string, code: string, message: string, next: string): never {
  throw new CanonicalApiException(400, 'VALIDATION_ERROR', message, false, next, [
    { field, code, message },
  ]);
}

/**
 * Decides the canonical codes stored with an address on save (FEAT-ADR-01 Slice A2, D12).
 * The typed text is matched again against `set`; a client never supplies codes on its own.
 * - A choice must name `set`'s version and be one of the candidates for this text.
 * - Without a choice, one candidate is stored as matched, several are refused (BR-ADR-01) and no
 *   match stores the text only.
 * - Codes from the in-code A1 seed are never stored (D11.7).
 */
export function resolveCanonical(
  text: AddressText,
  choice: CanonicalChoice | null,
  set: ReferenceSet,
  field: string
): CanonicalCodes {
  const result = normalizeAddress(
    {
      province: text.province,
      district: hasDistricts(set) ? text.district : null,
      ward: text.ward,
    },
    set.units,
    set.version
  );
  let picked: AddressCandidate | undefined;
  if (choice) {
    if (choice.reference_version !== set.version)
      refuse(
        `${field}.reference_version`,
        'REFERENCE_CHANGED',
        'Dữ liệu hành chính đã đổi phiên bản',
        'Kiểm tra lại địa chỉ rồi xác nhận lại'
      );
    picked =
      result.status === 'NOT_FOUND' ? undefined : result.candidates.find((c) => same(c, choice));
    if (!picked)
      refuse(
        field,
        'NOT_A_CANDIDATE',
        'Địa chỉ đã xác nhận không khớp với địa chỉ đã nhập',
        'Kiểm tra lại địa chỉ rồi chọn một kết quả'
      );
  } else if (result.status === 'AMBIGUOUS') {
    refuse(
      field,
      'CONFIRMATION_REQUIRED',
      'Địa chỉ khớp nhiều đơn vị hành chính, cần chọn một',
      'Kiểm tra địa chỉ và chọn đúng đơn vị hành chính'
    );
  } else if (result.status === 'MATCHED') {
    picked = result.candidates[0];
  }
  if (!picked || set.version === REFERENCE_VERSION) return NO_CODES;
  return {
    reference_version: set.version,
    province_code: picked.province.code,
    district_code: picked.district?.code ?? null,
    ward_code: picked.ward?.code ?? null,
  };
}

/**
 * The reference set a write matches against, or the declared retryable 503 when it cannot be read
 * or kept changing (D15.3). `tx` is the writing transaction: call this after the write has taken
 * all its other locks, so that exact version is held to commit (AddressReferenceStore.held) and
 * read on the transaction that stores the codes, and a version activated while the write waited is
 * the one checked (D12.2 REFERENCE_CHANGED). With `retry: 'snapshot'` (order create and validate,
 * inScopeSnapshot) a deadlock or serialization failure is passed on unchanged, so the snapshot
 * transaction retries; every other caller (warehouse and onboarding writes) has no such retry and
 * gets the retryable 503 instead of the raw driver error (D12.8). Order create and validate pass
 * `referenceUnavailable` to inScopeSnapshot, so the same 503 answers once its retries are used up.
 */
export async function activeReference(
  store: ReferenceHolder,
  tx: ReferenceWriter,
  retry: 'snapshot' | 'none' = 'none'
) {
  try {
    return await store.held(tx);
  } catch (error) {
    if (retry === 'snapshot' && isDeadlockOrSerializationError(error)) throw error;
    throw referenceUnavailable();
  }
}

/** The declared retryable 503 for reference data that cannot be read or kept changing (D12.8). */
export function referenceUnavailable() {
  return new CanonicalApiException(
    503,
    'SERVICE_UNAVAILABLE',
    'Dữ liệu hành chính đang tạm thời không sẵn sàng',
    true
  );
}

/** Response shape: null when no canonical codes are stored. */
export function canonicalView(codes: CanonicalCodes): CanonicalChoice | null {
  if (!codes.reference_version || !codes.province_code) return null;
  return {
    reference_version: codes.reference_version,
    province_code: codes.province_code,
    district_code: codes.district_code,
    ward_code: codes.ward_code,
  };
}

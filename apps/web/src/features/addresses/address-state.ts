import type { AddressNormalizeInput, AddressNormalizeResult } from '@shipde/contracts';

export type AddressCandidate = AddressNormalizeResult['candidates'][number];
export type AddressLevel = 'PROVINCE' | 'DISTRICT' | 'WARD';
export type AddressField = 'province' | 'district' | 'ward';
export type AddressDraft = Record<AddressField, string>;
export type FieldErrors = Partial<Record<AddressField, string>>;

/** What a host form may act on. Only CONFIRMED carries canonical codes (BR-ADR-01). */
export type AddressResolution =
  | { status: 'UNCHECKED' }
  | { status: 'NEEDS_CHOICE'; candidate_count: number }
  | { status: 'NOT_FOUND'; unmatched_level: AddressLevel }
  | { status: 'CONFIRMED'; candidate: AddressCandidate; reference_version: string };

export const EMPTY_DRAFT: AddressDraft = { province: '', district: '', ward: '' };
export const ADDRESS_FIELDS: readonly AddressField[] = ['province', 'district', 'ward'];
/** Same limit as the API (128 code points per unit). */
export const MAX_UNIT_LENGTH = 128;

export const FIELD_LABEL: Record<AddressField, string> = {
  province: 'Tỉnh/Thành phố',
  district: 'Quận/Huyện',
  ward: 'Phường/Xã',
};
export const LEVEL_FIELD: Record<AddressLevel, AddressField> = {
  PROVINCE: 'province',
  DISTRICT: 'district',
  WARD: 'ward',
};

/**
 * Client checks mirror the API and apply to exactly what is sent: trimmed text, with blank
 * optional levels omitted, so whitespace alone never blocks a check (D9.4).
 */
export function validateDraft(draft: AddressDraft): FieldErrors {
  const errors: FieldErrors = {};
  const body = toPreviewBody(draft);
  if (!body.province) errors.province = 'Nhập tỉnh/thành phố trước khi kiểm tra.';
  for (const field of ADDRESS_FIELDS) {
    const sent = body[field];
    if (sent && [...sent].length > MAX_UNIT_LENGTH)
      errors[field] = `${FIELD_LABEL[field]} tối đa ${MAX_UNIT_LENGTH} ký tự.`;
  }
  return errors;
}

/** Text is trimmed and blank optional levels are omitted: the API rejects empty strings and null. */
export function toPreviewBody(draft: AddressDraft): AddressNormalizeInput {
  const body: AddressNormalizeInput = { province: draft.province.trim() };
  const district = draft.district.trim();
  const ward = draft.ward.trim();
  if (district) body.district = district;
  if (ward) body.ward = ward;
  return body;
}

export function candidateLabel(candidate: AddressCandidate): string {
  return [candidate.ward, candidate.district, candidate.province]
    .filter((unit): unit is NonNullable<typeof unit> => unit !== null)
    .map((unit) => unit.name)
    .join(', ');
}

export function candidateCodes(candidate: AddressCandidate): string {
  return [candidate.province, candidate.district, candidate.ward]
    .filter((unit): unit is NonNullable<typeof unit> => unit !== null)
    .map((unit) => unit.code)
    .join(' / ');
}

export function resolutionOf(
  result: AddressNormalizeResult | null,
  confirmed: AddressCandidate | null
): AddressResolution {
  if (!result) return { status: 'UNCHECKED' };
  if (result.status === 'NOT_FOUND')
    return { status: 'NOT_FOUND', unmatched_level: result.unmatched_level ?? 'PROVINCE' };
  const candidate = result.status === 'MATCHED' ? result.candidates[0] : confirmed;
  if (!candidate) return { status: 'NEEDS_CHOICE', candidate_count: result.candidates.length };
  return { status: 'CONFIRMED', candidate, reference_version: result.reference_version };
}

/**
 * A miss asks to correct the spelling of that level. It never suggests clearing a lower level
 * "to see choices": with the ward cleared the API matches only down to the district (D9.1).
 */
export function notFoundMessage(level: AddressLevel): string {
  const label = FIELD_LABEL[LEVEL_FIELD[level]].toLowerCase();
  if (level === 'PROVINCE')
    return `Không tìm thấy ${label} này. Kiểm tra lại chính tả rồi kiểm tra lại địa chỉ.`;
  return `Không tìm thấy ${label} này trong cấp trên đã nhập. Kiểm tra lại chính tả ${label} (ví dụ tên đầy đủ hoặc số) rồi kiểm tra lại địa chỉ.`;
}

/** Names the levels a confirmed candidate lacks, so a partial address is never shown as full. */
export function missingLevelsNote(candidate: AddressCandidate): string | null {
  if (candidate.ward) return null;
  return candidate.district
    ? 'Địa chỉ chuẩn chỉ đến quận/huyện, chưa có phường/xã.'
    : 'Địa chỉ chuẩn chỉ đến tỉnh/thành phố, chưa có quận/huyện và phường/xã.';
}

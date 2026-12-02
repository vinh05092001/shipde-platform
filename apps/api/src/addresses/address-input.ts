import type { AddressInput } from './normalize';

const FIELDS = ['province', 'district', 'ward'] as const;
/** Matches the 128-character administrative columns already used by warehouses. */
export const MAX_UNIT_LENGTH = 128;

export interface FieldError {
  field: string;
  code: 'INVALID_TYPE' | 'UNKNOWN_FIELD' | 'REQUIRED' | 'TOO_LONG';
  message: string;
}

/**
 * Validates the preview body: province is required, district and ward are optional strings
 * (absent, not null). Error entries never echo submitted names or values.
 * Pure, so the controller decides how a rejection is reported.
 */
export function parseAddressInput(
  raw: unknown
): { input: AddressInput; fields?: never } | { input?: never; fields: FieldError[] } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {
      fields: [{ field: 'body', code: 'INVALID_TYPE', message: 'Body must be a JSON object' }],
    };
  }
  const body = raw as Record<string, unknown>;
  const fields: FieldError[] = [];
  // One entry without names: a client-supplied property name may itself be address text.
  if (Object.keys(body).some((key) => !(FIELDS as readonly string[]).includes(key)))
    fields.push({ field: 'body', code: 'UNKNOWN_FIELD', message: 'Body has unaccepted fields' });
  for (const key of FIELDS) {
    const value = body[key];
    if (key !== 'province' && value === undefined) continue;
    if (value !== undefined && typeof value !== 'string')
      fields.push({ field: key, code: 'INVALID_TYPE', message: 'Must be a string' });
    else if (!value?.trim())
      fields.push({ field: key, code: 'REQUIRED', message: 'A non-empty string is required' });
    else if ([...value].length > MAX_UNIT_LENGTH)
      fields.push({ field: key, code: 'TOO_LONG', message: 'At most 128 characters' });
  }
  if (fields.length) return { fields };
  const text = (value: unknown) => (typeof value === 'string' ? value : null);
  return {
    input: {
      province: body.province as string,
      district: text(body.district),
      ward: text(body.ward),
    },
  };
}

import { CanonicalApiException } from '../auth/auth.service';

/** D2: the closed set of data classes a shop sets a retention period for, in response order. */
export const DATA_CLASSES = [
  'SOURCE_ORDER_PII',
  'IMPORT_RAW_FILES',
  'EXPORT_FILES',
  'EVIDENCE_MEDIA',
] as const;
export type DataClass = (typeof DATA_CLASSES)[number];

/** D3: whole days; `null` means no automatic deletion. */
export const MIN_RETENTION_DAYS = 30;
export const MAX_RETENTION_DAYS = 3650;

const FIELDS = new Set(['data_class', 'retention_days']);
/** One `"key": value` pair of a flat JSON object; strings honour escapes. */
const PAIR = /"((?:[^"\\]|\\.)*)"[ \t\r\n]*:[ \t\r\n]*("(?:[^"\\]|\\.)*"|[^,}\s]+)/g;
/** The literal as written: JSON.parse would turn 365.0 or 3.65e2 into the integer 365. */
const DAYS_LITERAL = /^(?:null|[1-9][0-9]{1,3})$/;

// Field names only: submitted values never enter an error body.
function invalid(field: string, code = 'INVALID_VALUE'): never {
  throw new CanonicalApiException(
    400,
    'VALIDATION_ERROR',
    'Cấu hình lưu trữ không hợp lệ',
    false,
    undefined,
    [{ field, code, message: 'Kiểm tra trường này' }]
  );
}

/**
 * Strict PUT body: exactly `data_class` and `retention_days`, each once, with an integer literal
 * (or null) in range. `raw` is the request text the route-scoped reader decoded, so duplicate keys
 * and non-integer literals that JSON.parse would hide are still rejected.
 */
export function retentionInput(body: unknown, raw: unknown) {
  if (!body || typeof body !== 'object' || Array.isArray(body) || typeof raw !== 'string') {
    invalid('body');
  }
  const b = body as Record<string, unknown>;
  // `!== undefined`: an empty property name ("") is falsy but still an unknown key.
  const unknownKey = Object.keys(b).find((key) => !FIELDS.has(key));
  if (unknownKey !== undefined) invalid(unknownKey, 'UNKNOWN_FIELD');
  // Both allowed values are primitives, so `raw` is a flat object the PAIR scan reads in order.
  for (const key of Object.keys(b)) {
    if (b[key] !== null && typeof b[key] === 'object') invalid(key);
  }
  const seen = new Set<string>();
  let daysLiteral = '';
  for (const [, quotedKey, literal] of raw.matchAll(PAIR)) {
    const key = JSON.parse(`"${quotedKey}"`) as string;
    if (seen.has(key)) invalid(key, 'DUPLICATE_FIELD');
    seen.add(key);
    if (key === 'retention_days') daysLiteral = literal;
  }
  if (
    typeof b.data_class !== 'string' ||
    !(DATA_CLASSES as readonly string[]).includes(b.data_class)
  )
    invalid('data_class');
  if (!('retention_days' in b)) invalid('retention_days', 'REQUIRED');
  const days = b.retention_days;
  if (
    !DAYS_LITERAL.test(daysLiteral) ||
    (days !== null &&
      (typeof days !== 'number' || days < MIN_RETENTION_DAYS || days > MAX_RETENTION_DAYS))
  ) {
    invalid('retention_days');
  }
  return { data_class: b.data_class as DataClass, retention_days: days as number | null };
}

const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

export const isUuid = (value: string) => UUID.test(value);

export type RetentionInput = ReturnType<typeof retentionInput>;

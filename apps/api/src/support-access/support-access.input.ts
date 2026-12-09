import { CanonicalApiException } from '../auth/auth.service';

export const PURPOSES = [
  'SUPPORT_REQUEST',
  'ONBOARDING',
  'DATA_CORRECTION',
  'CARRIER_CONNECTION',
] as const;
export type GrantPurpose = (typeof PURPOSES)[number];
export const MAX_DURATION_HOURS = 72;
/** D9: a grant reads only, unless the shop explicitly allows writes. */
export const SCOPES = ['READ_ONLY', 'READ_WRITE'] as const;
export type GrantScope = (typeof SCOPES)[number];
export const DEFAULT_SCOPE: GrantScope = 'READ_ONLY';

export interface GrantInput {
  purpose: GrantPurpose;
  duration_hours: number;
  scope: GrantScope;
}

const WS = '[ \\t\\n\\r]*';
const STRING = '"(?:[^"\\\\\\u0000-\\u001f]|\\\\(?:["\\\\/bfnrt]|u[0-9a-fA-F]{4}))*"';
const NUMBER = '-?(?:0|[1-9]\\d*)(?:\\.\\d+)?(?:[eE][+-]?\\d+)?';
const ENTRY = new RegExp(
  `${WS}(${STRING})${WS}:${WS}(${STRING}|${NUMBER}|true|false|null)${WS}([,}])`,
  'y'
);
const OPEN = new RegExp(`^${WS}\\{${WS}`, 'y');
const INTEGER = /^-?(?:0|[1-9]\d*)$/;
const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

/** Client-supplied correlation ids reach logs and audit rows only when they are UUIDs (D6). */
export const isUuid = (value: unknown): value is string =>
  typeof value === 'string' && UUID.test(value);

/**
 * Strict reader for the flat create body (D7). It rejects what JSON.parse would silently accept:
 * a repeated key (last one wins) and a number literal that is not an exact integer (24.0000000001
 * rounds to 24). Such numbers become NaN, so validation names the field. Nested values are refused.
 */
export function readFlatJson(text: string): Record<string, unknown> {
  const out: Record<string, unknown> = Object.create(null);
  OPEN.lastIndex = 0;
  if (!OPEN.test(text)) throw new Error('not an object');
  let pos = OPEN.lastIndex;
  if (text[pos] === '}') pos += 1;
  else {
    for (;;) {
      ENTRY.lastIndex = pos;
      const m = ENTRY.exec(text);
      if (!m) throw new Error('not a flat object');
      const key = JSON.parse(m[1]) as string;
      if (Object.hasOwn(out, key)) throw new Error('duplicate key');
      const raw = m[2];
      const isNumber = raw[0] === '-' || (raw[0] >= '0' && raw[0] <= '9');
      const exact = INTEGER.test(raw) && Number.isSafeInteger(Number(raw));
      out[key] = isNumber ? (exact ? Number(raw) : Number.NaN) : JSON.parse(raw);
      pos = ENTRY.lastIndex;
      if (m[3] === '}') break;
    }
  }
  if (!new RegExp(`^${WS}$`).test(text.slice(pos))) throw new Error('trailing data');
  return out;
}

// Field names and codes only: submitted values and unknown key names never enter an error body.
function invalid(field: string, code = 'INVALID_VALUE'): never {
  throw new CanonicalApiException(
    400,
    'VALIDATION_ERROR',
    'Yêu cầu cấp quyền truy cập hỗ trợ không hợp lệ',
    false,
    undefined,
    [{ field, code, message: 'Kiểm tra trường này' }]
  );
}

export function grantInput(body: unknown): GrantInput {
  if (!body || typeof body !== 'object' || Array.isArray(body)) invalid('body', 'INVALID_JSON');
  const b = body as Record<string, unknown>;
  if (Object.keys(b).some((k) => k !== 'purpose' && k !== 'duration_hours' && k !== 'scope')) {
    invalid('body', 'UNKNOWN_FIELD');
  }
  const { purpose, duration_hours: hours, scope = DEFAULT_SCOPE } = b;
  if (typeof purpose !== 'string' || !(PURPOSES as readonly string[]).includes(purpose)) {
    invalid('purpose');
  }
  if (typeof hours !== 'number' || !Number.isInteger(hours)) invalid('duration_hours');
  if (hours < 1 || hours > MAX_DURATION_HOURS) invalid('duration_hours', 'OUT_OF_RANGE');
  // An explicit null is not "omitted": only a closed scope value or no key at all is accepted.
  if (typeof scope !== 'string' || !(SCOPES as readonly string[]).includes(scope)) invalid('scope');
  return { purpose: purpose as GrantPurpose, duration_hours: hours, scope: scope as GrantScope };
}

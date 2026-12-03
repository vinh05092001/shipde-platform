import { CanonicalApiException } from '../auth/auth.service';

/** D3: closed zone vocabulary (nội tỉnh, nội miền, cận miền, liên miền, tuyến đặc biệt). */
export const ZONES = [
  'INTRA_PROVINCE',
  'INTRA_REGION',
  'ADJACENT_REGION',
  'INTER_REGION',
  'SPECIAL',
] as const;
export const VAT_ROUNDING = ['HALF_UP', 'UP', 'DOWN'] as const;
export type Zone = (typeof ZONES)[number];

/** D4 bounds. Every amount is whole VND; the largest total stays far below 2^53. */
export const MAX_FEE_VND = 1_000_000_000;
export const MAX_WEIGHT_G = 1_000_000;
export const MAX_BRACKETS = 50;

const FIELDS = [
  'carrier_account_id',
  'service_code',
  'effective_from',
  'effective_to',
  'source_reference',
  'volumetric_divisor',
  'weight_rounding_step_g',
  'vat_rate_bps',
  'prices_include_vat',
  'vat_rounding',
  'zones',
];
const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const SERVICE = /^[A-Z0-9][A-Z0-9_]{0,63}$/;
const ZONE_KEYS = ['zone', 'brackets', 'extra_step'];
const BRACKET_KEYS = ['up_to_g', 'fee_vnd'];
const STEP_KEYS = ['step_g', 'fee_vnd'];

// Field names only: submitted values never enter an error body.
function invalid(field: string, code = 'INVALID_VALUE'): never {
  throw new CanonicalApiException(
    400,
    'VALIDATION_ERROR',
    'Biểu giá không hợp lệ',
    false,
    undefined,
    [{ field, code, message: 'Kiểm tra trường này' }]
  );
}

function record(value: unknown, field: string, keys: readonly string[]) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid(field);
  const r = value as Record<string, unknown>;
  // `!== undefined`: an empty property name ("") is falsy but still an unknown key.
  const unknownKey = Object.keys(r).find((key) => !keys.includes(key));
  // Reported on its container: a client-chosen key name is never echoed (D4).
  if (unknownKey !== undefined) invalid(field, 'UNKNOWN_FIELD');
  return r;
}

/** A JSON integer within bounds. The body reader turns non-integer number literals into NaN. */
function int(value: unknown, min: number, max: number, field: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max)
    invalid(field);
  return value;
}

function oneOf<T extends string>(value: unknown, allowed: readonly T[], field: string): T {
  if (typeof value !== 'string' || !(allowed as readonly string[]).includes(value)) invalid(field);
  return value as T;
}

/** Calendar date at UTC midnight; rejects impossible dates such as 2026-02-30. */
function date(value: unknown, field: string): Date {
  const d = typeof value === 'string' && DATE.test(value) ? new Date(`${value}T00:00:00Z`) : null;
  if (!d || Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== value) invalid(field);
  return d;
}

export interface BracketInput {
  up_to_g: number;
  fee_vnd: number;
}
export interface ZoneInput {
  zone: Zone;
  brackets: BracketInput[];
  extra_step: { step_g: number; fee_vnd: number } | null;
}

/** D4: brackets ascend strictly from 0 g; the optional extra step prices weight above the last. */
function zoneInput(value: unknown, i: number): ZoneInput {
  const at = `zones[${i}]`;
  const z = record(value, at, ZONE_KEYS);
  const list = z.brackets;
  if (!Array.isArray(list) || list.length === 0 || list.length > MAX_BRACKETS)
    invalid(`${at}.brackets`);
  let previous = 0;
  const brackets = list.map((raw, j) => {
    const bAt = `${at}.brackets[${j}]`;
    const b = record(raw, bAt, BRACKET_KEYS);
    const up_to_g = int(b.up_to_g, 1, MAX_WEIGHT_G, `${bAt}.up_to_g`);
    if (up_to_g <= previous) invalid(`${bAt}.up_to_g`, 'NOT_ASCENDING');
    previous = up_to_g;
    return { up_to_g, fee_vnd: int(b.fee_vnd, 0, MAX_FEE_VND, `${bAt}.fee_vnd`) };
  });
  let extra_step: ZoneInput['extra_step'] = null;
  if (z.extra_step !== null && z.extra_step !== undefined) {
    const e = record(z.extra_step, `${at}.extra_step`, STEP_KEYS);
    extra_step = {
      step_g: int(e.step_g, 1, MAX_WEIGHT_G, `${at}.extra_step.step_g`),
      fee_vnd: int(e.fee_vnd, 0, MAX_FEE_VND, `${at}.extra_step.fee_vnd`),
    };
  }
  return { zone: oneOf(z.zone, ZONES, `${at}.zone`), brackets, extra_step };
}

/** Strict create body: closed keys at every level, integer-only numbers and a required source. */
export function rateVersionInput(body: unknown) {
  const b = record(body, 'body', FIELDS);
  const carrierAccount = b.carrier_account_id;
  if (typeof carrierAccount !== 'string' || !UUID.test(carrierAccount))
    invalid('carrier_account_id');
  const service = b.service_code;
  if (typeof service !== 'string' || !SERVICE.test(service)) invalid('service_code');
  const source = typeof b.source_reference === 'string' ? b.source_reference.trim() : '';
  // Code points, as OpenAPI maxLength and PostgreSQL VARCHAR(512) count them (not UTF-16 units).
  if (!source || [...source].length > 512 || /\p{Cc}/u.test(source)) invalid('source_reference');
  const from = date(b.effective_from, 'effective_from');
  const to = b.effective_to == null ? null : date(b.effective_to, 'effective_to');
  if (to && to < from) invalid('effective_to', 'BEFORE_EFFECTIVE_FROM');
  if (typeof b.prices_include_vat !== 'boolean') invalid('prices_include_vat');
  if (!Array.isArray(b.zones) || b.zones.length === 0 || b.zones.length > ZONES.length)
    invalid('zones');
  const zones = b.zones.map(zoneInput);
  if (new Set(zones.map((z) => z.zone)).size !== zones.length) invalid('zones', 'DUPLICATE');
  return {
    carrier_account_id: carrierAccount.toLowerCase(),
    service_code: service,
    effective_from: from,
    effective_to: to,
    source_reference: source,
    volumetric_divisor:
      b.volumetric_divisor === null
        ? null
        : int(b.volumetric_divisor, 1000, 20000, 'volumetric_divisor'),
    weight_rounding_step_g: int(b.weight_rounding_step_g, 1, 10000, 'weight_rounding_step_g'),
    vat_rate_bps: int(b.vat_rate_bps, 0, 10000, 'vat_rate_bps'),
    prices_include_vat: b.prices_include_vat,
    vat_rounding: oneOf(b.vat_rounding, VAT_ROUNDING, 'vat_rounding'),
    zones,
  };
}

/** One step into a parsed body: an object property name or an array position. */
export type PathSegment = { key: string } | { index: number };

/** A closed object level of the create body: its keys, and the level each key's value opens. */
type ListLevel = { max: number; item: Level };
type Level = {
  keys: readonly string[];
  next?: Record<string, ListLevel | Level>;
};
const BRACKET_LEVEL: Level = { keys: BRACKET_KEYS };
const ZONE_LEVEL: Level = {
  keys: ZONE_KEYS,
  next: { brackets: { max: MAX_BRACKETS, item: BRACKET_LEVEL }, extra_step: { keys: STEP_KEYS } },
};
const BODY_LEVEL: Level = {
  keys: FIELDS,
  next: { zones: { max: ZONES.length, item: ZONE_LEVEL } },
};

/**
 * The contract field path for a structured location in the body, or null. Every segment must be
 * the right kind (key or index) and a member of the closed key set at its depth, with indexes
 * inside the contract's bounds, so a client key that merely spells a path ("zones[0].zone") is
 * never mistaken for one and never echoed (D4).
 */
export function contractFieldOf(path: readonly PathSegment[]): string | null {
  let level: Level | undefined = BODY_LEVEL;
  let text = '';
  for (let i = 0; i < path.length; i += 1) {
    const segment = path[i];
    if (!level || !('key' in segment) || !level.keys.includes(segment.key)) return null;
    text += text ? `.${segment.key}` : segment.key;
    const child: Level | ListLevel | undefined = level.next?.[segment.key];
    if (child && 'max' in child) {
      const item = path[i + 1];
      if (item === undefined) break;
      if (!('index' in item) || item.index >= child.max) return null;
      text += `[${item.index}]`;
      i += 1;
      level = child.item;
    } else level = child;
  }
  return text || null;
}

export function isUuid(value: string): boolean {
  return UUID.test(value);
}

export type RateVersionInput = ReturnType<typeof rateVersionInput>;

import { CanonicalApiException } from '../auth/auth.service';
import type { RateSimulationInput } from './rate-calculation';
import { MAX_SIDE_CM } from './rate-simulation-input';
import { MAX_WEIGHT_G, ZONES, type Zone } from './rate-version-input';

/** D8: a name is 1–120 code points after NFC, not blank and free of control characters. */
export const NAME_MAX_CODE_POINTS = 120;
const KEYS = ['name', 'zone', 'actual_weight_g', 'dimensions_cm', 'expected_total_vnd'];
const SIDES = ['length', 'width', 'height'] as const;

export type RateTestExampleInput = RateSimulationInput & {
  name: string;
  expected_total_vnd: number | null;
};

// Field names only: submitted values and client-chosen key names never enter an error body.
function invalid(field: string, code = 'INVALID_VALUE'): never {
  throw new CanonicalApiException(
    400,
    'VALIDATION_ERROR',
    'Ví dụ kiểm thử biểu giá không hợp lệ',
    false,
    undefined,
    [{ field, code, message: 'Kiểm tra trường này' }]
  );
}

function record(value: unknown, field: string, keys: readonly string[]) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid(field);
  const r = value as Record<string, unknown>;
  if (Object.keys(r).some((key) => !keys.includes(key))) invalid(field, 'UNKNOWN_FIELD');
  return r;
}

/** The strict reader turns a non-integer literal into NaN, so isSafeInteger rejects it too. */
function integer(value: unknown, min: number, max: number, field: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max)
    invalid(field);
  return value;
}

function name(value: unknown): string {
  if (typeof value !== 'string') invalid('name');
  const text = value.normalize('NFC');
  const length = [...text].length;
  if (/\p{Cc}/u.test(text) || text.trim().length === 0 || length > NAME_MAX_CODE_POINTS)
    invalid('name');
  return text;
}

function dimensions(value: unknown): RateSimulationInput['dimensions_cm'] {
  if (value === undefined || value === null) return null;
  const box = record(value, 'dimensions_cm', SIDES);
  const missing = SIDES.find((side) => !Object.hasOwn(box, side));
  if (missing) invalid(`dimensions_cm.${missing}`, 'DIMENSIONS_INCOMPLETE');
  const side = (key: (typeof SIDES)[number]) =>
    integer(box[key], 1, MAX_SIDE_CM, `dimensions_cm.${key}`);
  return { length: side('length'), width: side('width'), height: side('height') };
}

/**
 * D10: the create body of one test example. Keys are a closed set; `expected_total_vnd` must be
 * present, as a whole VND total or `null` (the parcel must not be priced, D8).
 */
export function rateTestExampleInput(body: unknown): RateTestExampleInput {
  const input = record(body, 'body', KEYS);
  if (!Object.hasOwn(input, 'name')) invalid('name', 'REQUIRED');
  if (typeof input.zone !== 'string' || !(ZONES as readonly string[]).includes(input.zone))
    invalid('zone');
  if (!Object.hasOwn(input, 'expected_total_vnd')) invalid('expected_total_vnd', 'REQUIRED');
  const expected = input.expected_total_vnd;
  return {
    name: name(input.name),
    zone: input.zone as Zone,
    actual_weight_g: integer(input.actual_weight_g, 0, MAX_WEIGHT_G, 'actual_weight_g'),
    dimensions_cm: dimensions(input.dimensions_cm),
    expected_total_vnd:
      expected === null
        ? null
        : integer(expected, 0, Number.MAX_SAFE_INTEGER, 'expected_total_vnd'),
  };
}

import { CanonicalApiException } from '../auth/auth.service';
import type { RateSimulationInput } from './rate-calculation';
import { MAX_WEIGHT_G, ZONES, type Zone } from './rate-version-input';

/** D5: the closed query of one simulation; dimensions are all three or none. */
export const SIMULATION_KEYS = ['zone', 'actual_weight_g', 'length_cm', 'width_cm', 'height_cm'];
const DIMENSIONS = ['length_cm', 'width_cm', 'height_cm'] as const;
/** Ten metres per side keeps every intermediate weight far below 2^53. */
export const MAX_SIDE_CM = 1000;
/** A plain decimal integer: no sign, no leading zero, no exponent, no fraction, no blanks. */
const DIGITS = /^(?:0|[1-9][0-9]{0,6})$/;

// Field names only: submitted values and client-chosen key names never enter an error body.
function invalid(field: string, code = 'INVALID_VALUE'): never {
  throw new CanonicalApiException(
    400,
    'VALIDATION_ERROR',
    'Ví dụ tính cước không hợp lệ',
    false,
    undefined,
    [{ field, code, message: 'Kiểm tra trường này' }]
  );
}

/** The raw query of the request target, also for an absolute-form target. */
export function queryOf(target: string): string {
  const withoutFragment = target.split('#')[0];
  if (URL.canParse(withoutFragment)) return new URL(withoutFragment).search.slice(1);
  const at = withoutFragment.indexOf('?');
  return at < 0 ? '' : withoutFragment.slice(at + 1);
}

function integer(value: string | undefined, min: number, max: number, field: string): number {
  if (value === undefined || !DIGITS.test(value)) invalid(field);
  const n = Number(value);
  if (n < min || n > max) invalid(field);
  return n;
}

/**
 * D5: reads the simulation example from the raw query string, not Express's parsed `req.query`,
 * which would turn a repeated key into an array and `a[b]=1` into an object. Every key must be one
 * of SIMULATION_KEYS and appear at most once; an unknown key is reported as `query`.
 */
export function rateSimulationInput(target: string): RateSimulationInput {
  const values = new Map<string, string>();
  for (const [key, value] of new URLSearchParams(queryOf(target))) {
    if (!SIMULATION_KEYS.includes(key)) invalid('query', 'UNKNOWN_FIELD');
    if (values.has(key)) invalid(key, 'DUPLICATE_KEY');
    values.set(key, value);
  }
  const zone = values.get('zone');
  if (zone === undefined || !(ZONES as readonly string[]).includes(zone)) invalid('zone');
  const actual_weight_g = integer(
    values.get('actual_weight_g'),
    0,
    MAX_WEIGHT_G,
    'actual_weight_g'
  );
  const given = DIMENSIONS.filter((key) => values.has(key));
  if (given.length > 0 && given.length < DIMENSIONS.length) {
    const missing = DIMENSIONS.find((key) => !values.has(key)) as string;
    invalid(missing, 'DIMENSIONS_INCOMPLETE');
  }
  const side = (key: (typeof DIMENSIONS)[number]) => integer(values.get(key), 1, MAX_SIDE_CM, key);
  return {
    zone: zone as Zone,
    actual_weight_g,
    dimensions_cm: given.length
      ? { length: side('length_cm'), width: side('width_cm'), height: side('height_cm') }
      : null,
  };
}

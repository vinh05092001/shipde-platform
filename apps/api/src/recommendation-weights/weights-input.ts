import { CanonicalApiException } from '../auth/auth.service';

/** The three ranking factors a shop weighs (FEAT-SEL-02 D2), in contract order. */
export const FACTORS = ['cost_weight', 'speed_weight', 'reliability_weight'] as const;
export type Factor = (typeof FACTORS)[number];
export type Weights = Record<Factor, number>;

/** D3: the profile every shop ranks with until it saves its own (version 0, never stored). */
export const DEFAULT_WEIGHTS: Readonly<Weights> = Object.freeze({
  cost_weight: 50,
  speed_weight: 30,
  reliability_weight: 20,
});

const FIELDS = new Set<string>(['expected_version', ...FACTORS]);
const MAX_VERSION = 2_147_483_647;

// Field names only: submitted values never enter an error body.
function invalid(field: string, code = 'INVALID_VALUE'): never {
  throw new CanonicalApiException(
    400,
    'VALIDATION_ERROR',
    'Trọng số đề xuất không hợp lệ',
    false,
    undefined,
    [{ field, code, message: 'Kiểm tra trường này' }]
  );
}

function integer(value: unknown, field: string, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max)
    invalid(field);
  return value;
}

/**
 * Strict save body: a closed key set, whole-percent weights 0..100 that add up to exactly 100 (D2),
 * and the version the caller last read (D4). The tenant never comes from the body.
 */
export function weightsInput(body: unknown): Weights & { expected_version: number } {
  if (!body || typeof body !== 'object' || Array.isArray(body)) invalid('body');
  const b = body as Record<string, unknown>;
  // `!== undefined`: an empty property name ("") is falsy but still an unknown key.
  const unknownKey = Object.keys(b).find((key) => !FIELDS.has(key));
  if (unknownKey !== undefined) invalid(unknownKey, 'UNKNOWN_FIELD');
  const expected_version = integer(b.expected_version, 'expected_version', 0, MAX_VERSION);
  const weights = {} as Weights;
  for (const factor of FACTORS) weights[factor] = integer(b[factor], factor, 0, 100);
  if (FACTORS.reduce((sum, factor) => sum + weights[factor], 0) !== 100)
    invalid('weights', 'SUM_NOT_100');
  return { expected_version, ...weights };
}

export type WeightsInput = ReturnType<typeof weightsInput>;

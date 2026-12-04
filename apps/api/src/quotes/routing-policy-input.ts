import { CanonicalApiException } from '../auth/auth.service';
import { ROUTING_STRATEGIES, type RoutingStrategy } from './routing-decision';

/** D7: every shop routes with this until it saves its own policy (version 0, never stored). */
export const DEFAULT_POLICY: Readonly<{ enabled: boolean; strategy: RoutingStrategy }> =
  Object.freeze({ enabled: false, strategy: 'BALANCED' });

const FIELDS = new Set<string>(['expected_version', 'enabled', 'strategy']);
const MAX_VERSION = 2_147_483_647;

// Field names only: submitted values never enter an error body.
function invalid(field: string, code = 'INVALID_VALUE'): never {
  throw new CanonicalApiException(
    400,
    'VALIDATION_ERROR',
    'Chính sách tự động chọn hãng không hợp lệ',
    false,
    undefined,
    [{ field, code, message: 'Kiểm tra trường này' }]
  );
}

export function isRoutingStrategy(value: unknown): value is RoutingStrategy {
  return typeof value === 'string' && (ROUTING_STRATEGIES as readonly string[]).includes(value);
}

/**
 * Strict save body (D8): exactly `expected_version` (the version last read, 0 for the default),
 * `enabled` and `strategy`. The tenant never comes from the body.
 */
export function routingPolicyInput(body: unknown) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) invalid('body');
  const b = body as Record<string, unknown>;
  // `!== undefined`: an empty property name ("") is falsy but still an unknown key.
  const unknownKey = Object.keys(b).find((key) => !FIELDS.has(key));
  if (unknownKey !== undefined) invalid(unknownKey, 'UNKNOWN_FIELD');
  const { expected_version, enabled, strategy } = b;
  if (
    typeof expected_version !== 'number' ||
    !Number.isInteger(expected_version) ||
    expected_version < 0 ||
    expected_version > MAX_VERSION
  )
    invalid('expected_version');
  if (typeof enabled !== 'boolean') invalid('enabled');
  if (!isRoutingStrategy(strategy)) invalid('strategy');
  return { expected_version, enabled, strategy };
}

export type RoutingPolicyInput = ReturnType<typeof routingPolicyInput>;

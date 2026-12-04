import { normalizeCarrierCode } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { CARRIERS, CATEGORIES, TRIGGERS } from '../claim-policies/claim-policy-input';
import { parseInstant } from './claim-deadline';

const FIELDS = new Set(['carrier_code', 'claim_category', 'trigger_event', 'trigger_occurred_at']);
/** Carrier clocks may run slightly ahead of ours; anything later has not happened yet. */
const CLOCK_SKEW_MS = 5 * 60 * 1000;

// Field names only: submitted values never enter an error body.
function invalid(field: string, code = 'INVALID_VALUE'): never {
  throw new CanonicalApiException(
    400,
    'VALIDATION_ERROR',
    'Yêu cầu tính hạn khiếu nại không hợp lệ',
    false,
    undefined,
    [{ field, code, message: 'Kiểm tra trường này' }]
  );
}

function oneOf<T extends string>(value: unknown, allowed: readonly T[], field: string): T {
  if (typeof value !== 'string' || !(allowed as readonly string[]).includes(value)) invalid(field);
  return value as T;
}

/**
 * FEAT-CLM-01 D5: a closed query of four required strings. Repeated or bracketed keys arrive as
 * arrays or objects and are refused. The carrier goes through the shared alias normaliser, then
 * must be a member of the claim policy carrier list (the alias map is a plain object).
 */
export function deadlineQuery(query: Record<string, unknown>, now: Date) {
  const unknownKey = Object.keys(query).find((key) => !FIELDS.has(key));
  // `!== undefined`: an empty property name ("") is falsy but still an unknown key.
  if (unknownKey !== undefined) invalid(unknownKey, 'UNKNOWN_FIELD');
  const raw = query.carrier_code;
  const carrier = typeof raw === 'string' ? normalizeCarrierCode(raw) : null;
  const carrier_code = oneOf(carrier, CARRIERS, 'carrier_code');
  const claim_category = oneOf(query.claim_category, CATEGORIES, 'claim_category');
  const trigger_event = oneOf(query.trigger_event, TRIGGERS, 'trigger_event');
  const trigger_occurred_at = parseInstant(query.trigger_occurred_at);
  if (!trigger_occurred_at) return invalid('trigger_occurred_at');
  if (trigger_occurred_at.getTime() > now.getTime() + CLOCK_SKEW_MS)
    invalid('trigger_occurred_at', 'IN_FUTURE');
  return { carrier_code, claim_category, trigger_event, trigger_occurred_at };
}

export type DeadlineQuery = ReturnType<typeof deadlineQuery>;

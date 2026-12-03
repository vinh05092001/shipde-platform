import { isUuid } from '../orders/order-input';

/**
 * Audit rows keep a correlation id only when it is a UUID. The id comes from the client's
 * X-Correlation-ID header, which accepts any 8-128 character token, so a client can put a phone
 * number or other free text there. Anything else is stored as null, never hashed (short phone
 * numbers are brute-forceable). The response meta.correlation_id is unchanged.
 */
export function auditCorrelationId(value: unknown): string | null {
  return isUuid(value) ? value : null;
}

/** The `correlation_id:<uuid>` audit reason, or null when the id is not a UUID. */
export function auditCorrelationReason(value: unknown): string | null {
  const id = auditCorrelationId(value);
  return id ? `correlation_id:${id}` : null;
}

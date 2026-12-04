import { uuid } from '../carrier-accounts/carrier-account-input';
import { CODE, invalid, liveQuoteInput } from './quote-input';
import { ROUTING_STRATEGIES, type RoutingOverride, type RoutingStrategy } from './routing-decision';

const OVERRIDE = ['carrier_account_id', 'service_code'];

/** FEAT-SEL-03 D9: absent means "use the shop's enabled policy"; anything else must be valid. */
function strategy(value: unknown): RoutingStrategy | null {
  if (value === undefined) return null;
  if (typeof value !== 'string' || !(ROUTING_STRATEGIES as readonly string[]).includes(value))
    invalid('strategy');
  return value as RoutingStrategy;
}

/** Absent or null is "no override"; otherwise exactly an account UUID and a service code. */
function override(value: unknown): RoutingOverride | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'object' || Array.isArray(value)) invalid('override');
  const o = value as Record<string, unknown>;
  if (Object.keys(o).some((key) => !OVERRIDE.includes(key))) invalid('override');
  const { carrier_account_id: id, service_code: code } = o;
  if (typeof id !== 'string' || !uuid.test(id)) invalid('override.carrier_account_id');
  if (typeof code !== 'string' || !CODE.test(code)) invalid('override.service_code');
  return { carrier_account_id: id.toLowerCase(), service_code: code };
}

/**
 * POST /shipping-options/routing-decision body (FEAT-SEL-03 D1): the live-quote body plus an
 * optional `strategy` (D9) and an optional `override`. Every other key is judged by `liveQuoteInput`,
 * so an unknown key is still rejected and errors name fields without echoing values.
 */
export function routingDecisionInput(body: unknown) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) invalid('body', 'REQUIRED');
  const { strategy: s, override: o, ...quote } = body as Record<string, unknown>;
  return {
    quote: liveQuoteInput(quote),
    strategy: strategy(s),
    override: override(o),
  };
}

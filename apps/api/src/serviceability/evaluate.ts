import { createHash } from 'node:crypto';
import type { CarrierCode, ServiceabilityOption } from '@shipde/contracts';
import type { CarrierRule, EligibilityRules } from './eligibility-rules';
import type { Endpoint, ServiceabilityInput } from './serviceability-input';
import type { ProbeOutcome } from './serviceability-probe';

/** Availability and reason codes are the contract's (`ServiceabilityOption` in openapi.yaml). */
export type Availability = ServiceabilityOption['availability'];
export type Reason = ServiceabilityOption['reasons'][number];
export type ReasonCode = Reason['code'];

export interface Verdict {
  availability: Availability;
  reasons: Reason[];
}

/** One connected account and one catalog service of its carrier. */
export interface Candidate {
  account: {
    id: string;
    carrier_code: CarrierCode;
    environment: string;
    status: string;
    expires_at: Date | null;
  };
  service: { code: string; service_type: string; evidence_level: string };
}

const verdict = (availability: Availability, ...codes: ReasonCode[]): Verdict => ({
  availability,
  reasons: codes.map((code) => ({ code })),
});

function missingLevels(rule: CarrierRule, input: ServiceabilityInput): Reason[] {
  const needed: (keyof Endpoint)[] =
    rule.address_level === 'WARD'
      ? ['district_code', 'ward_code']
      : rule.address_level === 'DISTRICT'
        ? ['district_code']
        : [];
  return (['origin', 'destination'] as const).flatMap((end) =>
    needed
      .filter((level) => input[end][level] === null)
      .map((level) => ({ code: 'ADDRESS_LEVEL_REQUIRED' as const, field: `${end}.${level}` }))
  );
}

/** Every rule the input breaks, in a fixed order, so equal inputs give equal reasons. */
function ruleViolations(rule: CarrierRule, serviceType: string, input: ServiceabilityInput) {
  const codes: ReasonCode[] = [];
  const ends = [input.origin.province_code, input.destination.province_code];
  if (ends.some((code) => rule.unserved_provinces.includes(code))) codes.push('ROUTE_NOT_SERVED');
  if (input.parcel.weight_g > rule.max_weight_g) codes.push('WEIGHT_LIMIT_EXCEEDED');
  const sides = input.parcel.dimensions_cm;
  if (sides && Math.max(...sides) > rule.max_side_cm) codes.push('SIZE_LIMIT_EXCEEDED');
  if (input.cod_amount_vnd > rule.max_cod_vnd) codes.push('COD_LIMIT_EXCEEDED');
  const goods = input.goods_categories;
  if (goods.some((g) => rule.prohibited_goods.includes(g))) codes.push('GOODS_PROHIBITED');
  const byService = Object.hasOwn(rule.service_type_goods, serviceType)
    ? rule.service_type_goods[serviceType]
    : [];
  if (goods.some((g) => byService.includes(g))) codes.push('GOODS_NOT_ALLOWED_FOR_SERVICE');
  return codes;
}

/**
 * Deterministic local decision, before any carrier is asked. Precedence: account state, then an
 * unconfirmed capability (no rule set, or catalog evidence not VERIFIED_OFFICIAL: the carrier
 * capability matrix requires PARTNER_CONFIRMATION_REQUIRED until partner confirmation, and the
 * placeholder limits are not evidence), then missing address levels, rule violations and a
 * known outage. `null` means only
 * the carrier can decide, and only its answer can make the option AVAILABLE (BR-AVL-01).
 */
export function precheck(
  candidate: Candidate,
  input: ServiceabilityInput,
  rules: EligibilityRules,
  now: Date
): Verdict | null {
  const { account, service } = candidate;
  if (account.status !== 'ACTIVE' && account.status !== 'DEGRADED')
    return verdict('ACCOUNT_ACTION_REQUIRED', 'ACCOUNT_NOT_ACTIVE');
  if (account.expires_at && account.expires_at.getTime() <= now.getTime())
    return verdict('ACCOUNT_ACTION_REQUIRED', 'ACCOUNT_EXPIRED');
  if (!Object.hasOwn(rules, account.carrier_code) || service.evidence_level !== 'VERIFIED_OFFICIAL')
    return verdict('UNKNOWN_ERROR', 'PARTNER_CONFIRMATION_REQUIRED');
  const rule = rules[account.carrier_code];
  const missing = missingLevels(rule, input);
  if (missing.length) return { availability: 'INPUT_REQUIRED', reasons: missing };
  const violations = ruleViolations(rule, service.service_type, input);
  if (violations.length) return verdict('UNSUPPORTED', ...violations);
  if (account.status === 'DEGRADED') return verdict('UNKNOWN_ERROR', 'CARRIER_DEGRADED');
  return null;
}

/** Maps the carrier's answer. Only an explicit rejection is UNSUPPORTED (BR-AVL-02). */
export function fromProbe(outcome: ProbeOutcome): Verdict {
  switch (outcome?.kind) {
    case 'SUPPORTED':
      return verdict('AVAILABLE');
    case 'REJECTED':
      return verdict('UNSUPPORTED', 'CARRIER_REJECTED');
    case 'AUTH_ERROR':
      return verdict('ACCOUNT_ACTION_REQUIRED', 'ACCOUNT_AUTH_FAILED');
    case 'TIMEOUT':
      return verdict('UNKNOWN_ERROR', 'CARRIER_TIMEOUT');
    case 'PROVIDER_ERROR':
      return verdict('UNKNOWN_ERROR', 'CARRIER_UNAVAILABLE');
    default:
      return verdict('UNKNOWN_ERROR', 'CARRIER_CHECK_UNAVAILABLE');
  }
}

/** Binds a result to the exact account, service and inputs it was decided for (BR-AVL-01). */
export function inputHash(candidate: Candidate, input: ServiceabilityInput): string {
  const end = (e: Endpoint) => [e.province_code, e.district_code, e.ward_code];
  const canonical = JSON.stringify([
    candidate.account.id,
    candidate.service.code,
    end(input.origin),
    end(input.destination),
    input.parcel.weight_g,
    input.parcel.dimensions_cm,
    input.cod_amount_vnd,
    input.goods_categories,
  ]);
  return createHash('sha256').update(canonical).digest('hex');
}

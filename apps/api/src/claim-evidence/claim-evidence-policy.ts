import type { ClaimPolicyVersion } from '@prisma/client';
import type { ClaimEvidenceChecklist, ClaimEvidenceCompleteness } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { localDate } from '../claim-deadlines/claim-deadline';
import {
  resolveEffectiveClaimPolicy,
  type PolicyReader,
} from '../claim-policies/claim-policy-effective';
import { CARRIERS, CATEGORIES, EVIDENCE } from '../claim-policies/claim-policy-input';
import type { AvailableChecklist, EvidenceCode } from './claim-evidence-view';

type Reason = NonNullable<ClaimEvidenceCompleteness['reason']>;

/** What A2 knows about the policy for one claim: the version in force, or why there is none. */
export type PolicyLookup =
  | { policy_day: string; policy: ClaimPolicyVersion; reason: null }
  | { policy_day: string; policy: null; reason: Reason };

/** The claim fields D8 needs: its type, creation time and the shipment's carrier. */
export type PolicyClaim = {
  claim_type: string;
  created_at: Date;
  shipment: { carrier_code: string };
};

/** Resolver refusals that mean "no single approved version applies"; any other error propagates. */
const RESOLVER_REASONS: Record<string, Reason> = {
  RULE_NOT_APPROVED: 'NO_APPROVED_POLICY',
  CONFLICT: 'POLICY_CONFLICT',
};

/**
 * D8: the shop's APPROVED version for the shipment's carrier and the claim's category whose range
 * holds the local day the claim was created. Read through the merged resolver with the caller's
 * snapshot client, pinned to `merchantId`. A refusal becomes a reason, never a guessed policy.
 */
export async function claimPolicyFor(
  tx: PolicyReader,
  merchantId: string,
  claim: PolicyClaim
): Promise<PolicyLookup> {
  const policy_day = localDate(claim.created_at);
  const carrier = claim.shipment.carrier_code;
  const category = claim.claim_type;
  if (!(CARRIERS as readonly string[]).includes(carrier))
    return { policy_day, policy: null, reason: 'UNSUPPORTED_CARRIER' };
  if (!(CATEGORIES as readonly string[]).includes(category))
    return { policy_day, policy: null, reason: 'UNSUPPORTED_CLAIM_TYPE' };
  try {
    const policy = await resolveEffectiveClaimPolicy(tx, merchantId, {
      carrier_code: carrier as (typeof CARRIERS)[number],
      claim_category: category as (typeof CATEGORIES)[number],
      on: policy_day,
    });
    return { policy_day, policy, reason: null };
  } catch (err) {
    const reason = err instanceof CanonicalApiException ? RESOLVER_REASONS[err.code] : undefined;
    if (reason) return { policy_day, policy: null, reason };
    throw err;
  }
}

const day = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : null);

/**
 * D9: mark each item the policy lists as required and give the verdict over the available items
 * (D10: only evidence this reader may see). A stored code outside the seven is never treated as
 * met: the verdict is UNKNOWN (POLICY_UNREADABLE) and nothing is marked required.
 */
export function withRequirements(
  view: AvailableChecklist,
  lookup: PolicyLookup
): ClaimEvidenceChecklist {
  const codes = lookup.policy?.evidence_requirements ?? [];
  const readable = codes.every((c) => (EVIDENCE as readonly string[]).includes(c));
  const reason: Reason | null = lookup.reason ?? (readable ? null : 'POLICY_UNREADABLE');
  const required = new Set<string>(reason ? [] : codes);
  const items = view.items.map((item) => ({ ...item, required: required.has(item.code) }));
  const missing = items
    .filter((i) => i.required && !i.available)
    .map((i) => i.code as EvidenceCode);
  const { policy } = lookup;
  const completeness: ClaimEvidenceCompleteness = {
    verdict: reason ? 'UNKNOWN' : missing.length > 0 ? 'INCOMPLETE' : 'COMPLETE',
    reason,
    policy_day: lookup.policy_day,
    policy: policy && {
      id: policy.id,
      version: policy.version,
      effective_from: day(policy.effective_from) as string,
      effective_to: day(policy.effective_to),
    },
    required_count: required.size,
    missing,
  };
  return { ...view, items, completeness };
}

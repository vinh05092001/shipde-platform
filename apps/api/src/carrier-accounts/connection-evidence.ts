import type { Prisma } from '@prisma/client';
import type {
  Environment,
  EvidenceLevel,
  Support,
} from '../carrier-capabilities/capability-catalog';
import type { CapabilityRegistry } from '../carrier-capabilities/capability-registry';
import type { TestResult } from './carrier-probe';

export interface ProbeEvidence {
  capability: 'AUTHENTICATE' | 'SHOP_ACCESS';
  support: Support;
  evidence_level: EvidenceLevel;
}

const PROBED = ['AUTHENTICATE', 'SHOP_ACCESS'] as const;
// Results that prove a capability is absent for this account, by the capability they disprove.
const DENIED: Record<string, readonly string[]> = {
  CARRIER_AUTH_REQUIRED: PROBED,
  CARRIER_SHOP_NOT_GRANTED: ['SHOP_ACCESS'],
};

/**
 * FEAT-CAR-06 A2 (D8): the latest connection test replaces both probe capabilities. What the probe
 * exercised on the account is SUPPORTED at VERIFIED_PARTNER (confirmed in the carrier's sandbox or
 * production by the shop); what it disproved is UNSUPPORTED at the same level; anything it could not
 * decide (timeout, outage, a shop list cut at its bound) is TEMPORARILY_UNAVAILABLE and UNVERIFIED,
 * so an earlier verification no longer counts.
 */
export function connectionEvidence(result: TestResult): ProbeEvidence[] {
  const denied = DENIED[result.error_code ?? ''] ?? [];
  return PROBED.map((capability) => {
    if (result.capabilities.includes(capability))
      return { capability, support: 'SUPPORTED', evidence_level: 'VERIFIED_PARTNER' };
    if (denied.includes(capability))
      return { capability, support: 'UNSUPPORTED', evidence_level: 'VERIFIED_PARTNER' };
    return { capability, support: 'TEMPORARILY_UNAVAILABLE', evidence_level: 'UNVERIFIED' };
  });
}

/**
 * Writes both probe capabilities in the caller's transaction, sourced to the test request. A newer
 * stored observation wins (the registry answers STALE), so a slow commit cannot roll evidence back.
 */
export async function recordProbeEvidence(
  registry: Pick<CapabilityRegistry, 'record'>,
  tx: Prisma.TransactionClient,
  target: { merchant_id: string; account_id: string; environment: string | null },
  command_id: string,
  observed_at: Date,
  result: TestResult,
  carrier: string
) {
  for (const evidence of connectionEvidence(result)) {
    if (carrier === 'GHTK' && evidence.capability !== 'AUTHENTICATE') continue;
    await registry.record(
      {
        ...evidence,
        merchant_id: target.merchant_id,
        account_id: target.account_id,
        environment: target.environment as Environment,
        source: 'CONNECTION_TEST',
        source_ref: command_id,
        observed_at,
      },
      tx
    );
  }
}

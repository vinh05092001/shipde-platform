import type { Prisma } from '@prisma/client';
import {
  CAPABILITIES,
  effectiveCapabilities,
  type CapabilityView,
  type EvidenceRow,
} from './capability-catalog';

/** Normalized refusal before any carrier call (CARRIER-ADAPTER "Normalized command outcomes"). */
export type CapabilityRefusal =
  | 'UNSUPPORTED'
  | 'PARTNER_CONFIRMATION_REQUIRED'
  | 'TEMPORARILY_UNAVAILABLE';
export type CapabilityDecision = { allowed: true } | { allowed: false; outcome: CapabilityRefusal };

const VERIFIED_LEVELS: readonly string[] = ['VERIFIED_OFFICIAL', 'VERIFIED_PARTNER'];
const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

/**
 * FEAT-CAR-06 A2 (D9). A recorded or default refusal is returned as is. SUPPORTED allows a command
 * in production only when verified for this account (the matrix: public documentation proves
 * feasibility, not permission) and in sandbox only at an official or partner evidence level.
 * A capability with neither default nor evidence, or an unknown environment, is UNSUPPORTED.
 */
export function decideCapability(
  environment: string,
  view: CapabilityView | undefined
): CapabilityDecision {
  if (!view || (environment !== 'sandbox' && environment !== 'production'))
    return { allowed: false, outcome: 'UNSUPPORTED' };
  if (view.support !== 'SUPPORTED') return { allowed: false, outcome: view.support };
  const proven =
    environment === 'production'
      ? view.verified_for_account
      : VERIFIED_LEVELS.includes(view.evidence_level);
  return proven ? { allowed: true } : { allowed: false, outcome: 'PARTNER_CONFIRMATION_REQUIRED' };
}

export interface CapabilityCheckInput {
  merchant_id: string;
  account_id: string;
  capability: string;
}

type Reader = (
  client: Prisma.TransactionClient,
  merchant_id: string,
  account_ids: string[]
) => Promise<EvidenceRow[]>;

/**
 * Reads the account (tenant-bound) and its evidence in the caller's transaction and decides. The
 * caller has already authorized and scoped the account; an account that is not the merchant's or has
 * no environment throws, naming the field only.
 */
export async function checkCapability(
  client: Prisma.TransactionClient,
  input: CapabilityCheckInput,
  evidenceFor: Reader
): Promise<CapabilityDecision> {
  const bad = (field: string): never => {
    throw new Error(`Invalid capability check: ${field}`);
  };
  if (typeof input.merchant_id !== 'string' || !UUID.test(input.merchant_id)) bad('merchant_id');
  if (typeof input.account_id !== 'string' || !UUID.test(input.account_id)) bad('account_id');
  if (!CAPABILITIES.includes(input.capability)) bad('capability');
  const merchant_id = input.merchant_id.toLowerCase();
  const account = await client.carrierAccount.findFirst({
    where: { merchant_id, id: input.account_id.toLowerCase(), environment: { not: null } },
    select: { id: true, carrier_code: true, environment: true },
  });
  if (!account?.environment) return bad('account');
  const rows = await evidenceFor(client, merchant_id, [account.id]);
  const view = effectiveCapabilities(account.carrier_code, account.environment, rows).find(
    (v) => v.capability === input.capability
  );
  return decideCapability(account.environment, view);
}

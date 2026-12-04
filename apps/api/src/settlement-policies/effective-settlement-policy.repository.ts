// FEAT-SET-01 A3: load the approved settlement policy versions of a shop's carrier accounts in one
// query (D14). The caller supplies the session shop id and accounts already inside the actor's
// grants, and runs this in its own transaction.
import type { Prisma } from '@prisma/client';
import type { ApprovedPolicyRow } from './effective-settlement-policy';
import { isUuid } from './settlement-policy-input';

/** At most this many carrier accounts per call; one page of waybills spans far fewer. */
export const MAX_ACCOUNTS_PER_LOAD = 500;

/** Only the columns the prediction needs; `source_reference` and `review_note` are never read. */
export const APPROVED_POLICY_SELECT = {
  id: true,
  carrier_account_id: true,
  version: true,
  status: true,
  eligibility_days_after_delivery: true,
  batch_weekdays: true,
  batch_cutoff_time: true,
  transfer_lag_business_days: true,
  holidays: true,
  effective_from: true,
  effective_to: true,
} as const satisfies Prisma.SettlementPolicyVersionSelect;

type PolicyReader = Pick<Prisma.TransactionClient, 'settlementPolicyVersion'>;

/**
 * APPROVED versions of `carrierAccountIds` inside `merchantId`, ordered by account and range start.
 * Throws a TypeError before any read on a non-UUID id or more than MAX_ACCOUNTS_PER_LOAD accounts.
 */
export async function loadApprovedSettlementPolicies(
  db: PolicyReader,
  merchantId: string,
  carrierAccountIds: readonly string[]
): Promise<ApprovedPolicyRow[]> {
  if (typeof merchantId !== 'string' || !isUuid(merchantId))
    throw new TypeError('merchantId must be a UUID');
  if (
    !Array.isArray(carrierAccountIds) ||
    !carrierAccountIds.every((id) => typeof id === 'string' && isUuid(id))
  )
    throw new TypeError('carrierAccountIds must be UUIDs');
  const accounts = [...new Set(carrierAccountIds.map((id) => id.toLowerCase()))];
  if (accounts.length > MAX_ACCOUNTS_PER_LOAD)
    throw new TypeError(`at most ${MAX_ACCOUNTS_PER_LOAD} carrier accounts per load`);
  if (accounts.length === 0) return [];
  return db.settlementPolicyVersion.findMany({
    where: {
      merchant_id: merchantId,
      carrier_account_id: { in: accounts },
      status: 'APPROVED',
    },
    select: APPROVED_POLICY_SELECT,
    orderBy: [{ carrier_account_id: 'asc' }, { effective_from: 'asc' }],
  });
}

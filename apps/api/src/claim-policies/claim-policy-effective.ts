import type { ClaimPolicyVersion, Prisma } from '@prisma/client';
import { CanonicalApiException } from '../auth/auth.service';
import { coversDay, dayValue } from '../claim-deadlines/claim-deadline';
import type { EffectiveInput } from './claim-policy-input';

/** FEAT-CLP-01 A2 status of a reviewed version; drafts, versions under review and rejected never count. */
const APPROVED = 'APPROVED';

/** Any Prisma client that can read policy rows: the service client or a consumer's transaction. */
export type PolicyReader = Pick<Prisma.TransactionClient, 'claimPolicyVersion'>;

/**
 * D22: the shop's APPROVED version of a carrier and category whose inclusive effective range holds
 * the local day `on`. None is 422 RULE_NOT_APPROVED and two are 409 CONFLICT: a policy is never
 * guessed. Pass a transaction client to read inside the caller's own snapshot. The stored row is
 * returned (dates as Date); the HTTP route serializes it with `toPolicy`.
 */
export async function resolveEffectiveClaimPolicy(
  client: PolicyReader,
  merchantId: string,
  key: EffectiveInput
): Promise<ClaimPolicyVersion> {
  const value = dayValue(key.on);
  const rows = await client.claimPolicyVersion.findMany({
    where: {
      merchant_id: merchantId,
      carrier_code: key.carrier_code,
      claim_category: key.claim_category,
      status: APPROVED,
      effective_from: { lte: value },
      OR: [{ effective_to: null }, { effective_to: { gte: value } }],
    },
    orderBy: { version: 'desc' },
    take: 2,
  });
  // The database filter is re-checked in code, so a widened query can never pick a policy.
  const effective = rows.filter(
    (row) => row.merchant_id === merchantId && row.status === APPROVED && coversDay(row, key.on)
  );
  if (effective.length === 0)
    throw new CanonicalApiException(
      422,
      'RULE_NOT_APPROVED',
      'Chưa có chính sách khiếu nại đã duyệt áp dụng cho ngày này'
    );
  // A2 keeps approved ranges apart; if two still cover the day the read does not pick one.
  if (effective.length > 1)
    throw new CanonicalApiException(
      409,
      'CONFLICT',
      'Có nhiều chính sách đã duyệt cùng áp dụng cho ngày này'
    );
  return effective[0];
}

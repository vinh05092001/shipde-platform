import type { Prisma } from '@prisma/client';
import type { RateVersion } from '@shipde/contracts';
import { approvedOn, coverageOf } from '../rate-versions/rate-effective.service';
import {
  accountFilter,
  type RateActor,
  toRateVersion,
} from '../rate-versions/rate-versions.service';

/** Why the approved path did not price the shipment (D10); APPLIED when it did. */
export type ApprovedGap = 'NOT_GRANTED' | 'SERVICE_UNRESOLVED' | 'SERVICE_AMBIGUOUS' | 'UNCOVERED';

export type ApprovedRead = { status: ApprovedGap } | { status: 'APPLIED'; version: RateVersion };

interface ShipmentKey {
  order_id: string;
  carrier_account_id: string;
}

/**
 * FEAT-AUD-01 A2 reads, inside the caller's snapshot (D10, D11): the carrier account grant, the
 * one quoted service of the order on the shipment's account, then the APPROVED version of that
 * account and service covering `rate_date` with its rules. Every read is pinned to the session shop.
 */
export async function readApprovedVersion(
  tx: Prisma.TransactionClient,
  actor: RateActor,
  shipment: ShipmentKey,
  rate_date: string
): Promise<ApprovedRead> {
  const merchant_id = actor.merchantId;
  const account = shipment.carrier_account_id;
  // FEAT-RATE-02 D2: contract prices of an account are visible only inside its grant.
  const granted = (await accountFilter(tx, actor)).carrier_account_id?.in;
  if (granted && !granted.includes(account.toLowerCase())) return { status: 'NOT_GRANTED' };
  // D11: the shipment carries no service code; the order's quotes for this account name it.
  const quoted = await tx.quoteSnapshot.findMany({
    where: { merchant_id, order_id: shipment.order_id, carrier_account_id: account },
    distinct: ['service_code'],
    select: { service_code: true },
    orderBy: { service_code: 'asc' },
  });
  if (quoted.length === 0) return { status: 'SERVICE_UNRESOLVED' };
  if (quoted.length > 1) return { status: 'SERVICE_AMBIGUOUS' };
  const [{ service_code }] = quoted;
  const rows = await tx.rateContractVersion.findMany({
    where: approvedOn(merchant_id, account, service_code, rate_date),
    include: { rules: { where: { merchant_id } } },
    orderBy: { version: 'desc' },
    take: 2,
  });
  // FEAT-RATE-04 D4: two covering approved versions fail closed (500), never one picked.
  coverageOf(rows);
  const [row] = rows;
  return row ? { status: 'APPLIED', version: toRateVersion(row) } : { status: 'UNCOVERED' };
}

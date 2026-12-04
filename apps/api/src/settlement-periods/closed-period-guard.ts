import type { Prisma } from '@prisma/client';
import { CanonicalApiException } from '../auth/auth.service';

type Tx = Prisma.TransactionClient;

/** FEAT-BAT-03 D2/D8: the one answer for a write into a CLOSED settlement period. */
export const periodClosed = () =>
  new CanonicalApiException(409, 'PERIOD_CLOSED', 'Kỳ đối soát đã đóng', false);

/**
 * FEAT-BAT-03 A2 (D10, D11): a write that changes the money of a carrier batch refuses it while the
 * settlement period the batch was promoted into is CLOSED. One statement finds the settlement batch
 * of (shop, carrier account, batch reference) and locks its period row FOR SHARE: a close (FOR NO
 * KEY UPDATE) waits for this transaction, and a statement that waited for a close re-reads the row
 * (READ COMMITTED), so the status it sees is the committed one. A reference never promoted has no
 * period and passes. Call it after the writer's own locks: close takes no lock after the period row.
 */
export async function assertBatchPeriodOpen(
  tx: Tx,
  merchantId: string,
  carrierAccountId: string,
  batchRef: string
): Promise<void> {
  const periods = await tx.$queryRaw<{ status: string }[]>`
    SELECT p.status FROM audit_periods p
    JOIN settlement_batches b ON b.period_id = p.id AND b.merchant_id = p.merchant_id
    WHERE b.merchant_id = ${merchantId}::uuid
      AND b.carrier_account_id = ${carrierAccountId}::uuid
      AND b.external_batch_ref = ${batchRef}
    FOR SHARE OF p`;
  if (periods.some((p) => p.status !== 'OPEN')) throw periodClosed();
}

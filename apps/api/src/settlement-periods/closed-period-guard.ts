import type { Prisma } from '@prisma/client';
import { CanonicalApiException } from '../auth/auth.service';

type Tx = Prisma.TransactionClient;

/** FEAT-BAT-03 D2/D8: the one answer for a write into a CLOSED settlement period. */
export const periodClosed = () =>
  new CanonicalApiException(409, 'PERIOD_CLOSED', 'Kỳ đối soát đã đóng', false);

/**
 * FEAT-BAT-03 D11: the one serialization point of a carrier batch reference, (shop, carrier account,
 * batch reference). A transaction-scoped advisory lock, so it exists before any settlement batch row
 * does: the allocation and reversal writers take it (through the guard) and so do the two writers
 * that attach a reference to a period, statement promotion and manual batch registration, before
 * they lock the period row. It is the FEAT-BNK-03 D5 batch lock; taking it twice in one
 * transaction is a no-op. Never take it while holding a period row lock.
 */
export async function lockBatchReference(
  tx: Tx,
  merchantId: string,
  carrierAccountId: string,
  batchRef: string
): Promise<void> {
  const key = `bnk03:${merchantId}:${carrierAccountId}:${batchRef}`;
  await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtextextended(${key}, 0))`;
}

/**
 * FEAT-BAT-03 A2 (D10, D11): a write that changes the money of a carrier batch refuses it while the
 * settlement period the batch belongs to is CLOSED. It first takes the reference lock, so a promotion
 * or registration of the same reference either committed before (its batch is found below) or waits
 * for this transaction (the write lands while the reference still has no period). Then one statement
 * finds the settlement batch of (shop, carrier account, batch reference) and locks its period row FOR
 * SHARE: a close (FOR NO KEY UPDATE) waits for this transaction, and a statement that waited for a
 * close re-reads the row (READ COMMITTED), so the status it sees is the committed one. A reference
 * with no settlement batch has no period and passes. Call it after the writer's own row locks.
 */
export async function assertBatchPeriodOpen(
  tx: Tx,
  merchantId: string,
  carrierAccountId: string,
  batchRef: string
): Promise<void> {
  await lockBatchReference(tx, merchantId, carrierAccountId, batchRef);
  const periods = await tx.$queryRaw<{ status: string }[]>`
    SELECT p.status FROM audit_periods p
    JOIN settlement_batches b ON b.period_id = p.id AND b.merchant_id = p.merchant_id
    WHERE b.merchant_id = ${merchantId}::uuid
      AND b.carrier_account_id = ${carrierAccountId}::uuid
      AND b.external_batch_ref = ${batchRef}
    FOR SHARE OF p`;
  if (periods.some((p) => p.status !== 'OPEN')) throw periodClosed();
}

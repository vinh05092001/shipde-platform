import type { Prisma } from '@prisma/client';
import { redactSensitiveData } from '@shipde/config';
import { auditCorrelationId } from '../audit/audit-correlation';
import type { CapabilityRegistry } from '../carrier-capabilities/capability-registry';
import type { Caller } from './carrier-account-store';
import type { ProbeRun } from './carrier-probe';
import { recordProbeEvidence } from './connection-evidence';
import { type Prepared, view } from './connection-test-input';

export const TEST_ROW = {
  id: true,
  account_id: true,
  operation: true,
  status: true,
  account_status: true,
  checked_at: true,
  latency_ms: true,
  error_code: true,
  capabilities: true,
} as const;

export async function recordConnectionTest(
  capabilities: CapabilityRegistry,
  tx: Prisma.TransactionClient,
  caller: Caller,
  p: Prepared,
  { result, ran }: ProbeRun,
  latency_ms: number
) {
  const merchant_id = caller.merchantId;
  const { next, ...outcome } = result;
  // Lock the account first (as prepare does) so the environment read below holds until commit.
  await tx.$queryRaw`SELECT id FROM carrier_accounts WHERE merchant_id = ${merchant_id}::uuid AND id = ${p.account.id}::uuid FOR UPDATE`;
  // Only TESTING moves, and only while the tested credential version is still current.
  if (next && p.account.status === 'TESTING') {
    await tx.carrierAccount.updateMany({
      where: {
        merchant_id,
        id: p.account.id,
        status: 'TESTING',
        encrypted_credentials: p.version.id,
      },
      data: { status: next },
    });
  }
  const account = await tx.carrierAccount.findFirstOrThrow({
    where: { merchant_id, id: p.account.id },
    select: { status: true, environment: true, encrypted_credentials: true },
  });
  const checked_at = new Date();
  const row = await tx.carrierTestRequest.update({
    where: { id: p.request, merchant_id, status: 'PENDING' },
    data: { ...outcome, latency_ms, checked_at, account_status: account.status },
    select: TEST_ROW,
  });
  // FEAT-CAR-06 A2 (D8): evidence commits with the result, only from a probe that ran, for the
  // probed environment and while the tested credential is still current (CAR-04 D9.4).
  if (
    ran &&
    account.environment === p.account.environment &&
    account.encrypted_credentials === p.version.id
  ) {
    const target = { merchant_id, account_id: p.account.id, environment: account.environment };
    await recordProbeEvidence(
      capabilities,
      tx,
      target,
      row.id,
      checked_at,
      result,
      p.account.carrier_code
    );
  }
  await tx.auditLog.create({
    data: {
      merchant_id,
      user_id: caller.userId,
      actor: caller.userId,
      action: 'carrier.test.completed',
      entity_type: 'carrier_account',
      entity_id: p.account.id,
      new_value: redactSensitiveData({
        correlation_id: auditCorrelationId(caller.correlationId),
        command_id: row.id,
        ...outcome,
        latency_ms,
        account_status: account.status,
      }) as Prisma.InputJsonObject,
    },
  });
  return view(row, account.status);
}

import { randomUUID } from 'node:crypto';
import { OutboxStatusEnum, Prisma } from '@prisma/client';
import type { PrismaService } from '../prisma/prisma.service';
import { emitExpiry, expiryOpeningKey } from './credential-expiry-event';

/** Bounds one sweep; accounts beyond it are reached on a later tick. */
export const EXPIRY_SWEEP_LIMIT = 500;
/** Verified states: only these expire (D12), and only these prove a newer token tested (D14). */
const VERIFIED = new Set(['ACTIVE', 'DEGRADED']);

type Tx = Prisma.TransactionClient;
type Pair = { merchant_id: string; account_id: string };
interface Version {
  id: string;
  version: number;
  status: string;
  expires_at: Date | null;
  expiry_incident_id: string | null;
  expiry_resolved_at: Date | null;
}

/** D12: the current version of a verified account expires once, when its declared date passed. */
export function shouldExpire(account: string, v: Version, current: string, at: Date) {
  return (
    VERIFIED.has(account) &&
    v.id === current &&
    v.status === 'CURRENT' &&
    !v.expiry_incident_id &&
    v.expires_at !== null &&
    v.expires_at <= at
  );
}

/** D14: an open incident ends once a newer token passed its test, or nothing is left to fix. */
export function shouldResolve(account: string, v: Version) {
  if (!v.expiry_incident_id || v.expiry_resolved_at) return false;
  return account === 'REVOKED' || (v.status !== 'CURRENT' && VERIFIED.has(account));
}

/**
 * Accounts with work to do now: a due CURRENT version on a verified account, or an open incident
 * that `shouldResolve` would end. An incident that cannot resolve yet (EXPIRED, never rotated) is
 * not a candidate, and the random order keeps a backlog over the limit from starving the rest.
 */
export function candidates(only: Prisma.Sql, limit: number) {
  return Prisma.sql`
    SELECT c.merchant_id, c.account_id FROM (
      SELECT DISTINCT a.merchant_id::text AS merchant_id, a.id::text AS account_id
      FROM carrier_credential_versions v
      JOIN carrier_accounts a ON a.merchant_id = v.merchant_id AND a.id = v.account_id
      WHERE a.environment IS NOT NULL ${only} AND (
        (v.status = 'CURRENT' AND v.expiry_incident_id IS NULL AND v.expires_at <= now()
          AND a.status IN ('ACTIVE', 'DEGRADED'))
        OR (v.expiry_incident_id IS NOT NULL AND v.expiry_resolved_at IS NULL
          AND (a.status = 'REVOKED'
            OR (v.status <> 'CURRENT' AND a.status IN ('ACTIVE', 'DEGRADED')))))
    ) c
    ORDER BY random()
    LIMIT ${limit}`;
}

/**
 * Expires verified accounts past their declared credential expiry and resolves incidents whose
 * token was replaced and tested (AC-CAR-05-06). Each account is reconciled alone, so one failure
 * never holds back the others. `merchants` narrows a run to given tenants (tests).
 */
export async function sweepCredentialExpiry(
  db: PrismaService,
  { limit = EXPIRY_SWEEP_LIMIT, merchants }: { limit?: number; merchants?: string[] } = {}
) {
  const only = merchants ? Prisma.sql`AND a.merchant_id = ANY(${merchants}::uuid[])` : Prisma.empty;
  const pairs = await db.$queryRaw<Pair[]>(candidates(only, limit));
  const total = { expired: 0, resolved: 0, failed: 0 };
  for (const pair of pairs) {
    try {
      const r = await reconcileExpiry(db, pair.merchant_id, pair.account_id);
      total.expired += r.expired;
      total.resolved += r.resolved;
    } catch {
      // Retried on the next tick; the caller logs the count only.
      total.failed += 1;
    }
  }
  return total;
}

/** Locks one tenant-qualified account, then resolves before expiring so a new cycle can open. */
export function reconcileExpiry(db: PrismaService, merchant_id: string, account_id: string) {
  return db.$transaction(
    async (tx) => {
      const result = { expired: 0, resolved: 0 };
      const [account] = await tx.$queryRaw<{ status: string; current: string; at: Date }[]>`
        SELECT status, encrypted_credentials AS current, clock_timestamp() AS at
        FROM carrier_accounts
        WHERE merchant_id = ${merchant_id}::uuid AND id = ${account_id}::uuid
          AND environment IS NOT NULL
        FOR UPDATE`;
      if (!account) return result;
      const versions = await tx.carrierCredentialVersion.findMany({
        where: {
          merchant_id,
          account_id,
          OR: [
            { status: 'CURRENT' },
            { expiry_incident_id: { not: null }, expiry_resolved_at: null },
          ],
        },
        select: {
          id: true,
          version: true,
          status: true,
          expires_at: true,
          expiry_incident_id: true,
          expiry_resolved_at: true,
        },
      });
      const scope = { merchant_id, account_id };
      for (const v of versions) {
        if (shouldResolve(account.status, v))
          result.resolved += await resolve(tx, scope, v, account.at);
      }
      const due = versions.find((v) =>
        shouldExpire(account.status, v, account.current, account.at)
      );
      if (due) result.expired += await expire(tx, scope, account.status, due, account.at);
      return result;
    },
    { isolationLevel: 'ReadCommitted' }
  );
}

async function expire(tx: Tx, scope: Pair, from: string, v: Version, at: Date) {
  const incident_id = randomUUID();
  const claimed = await tx.carrierCredentialVersion.updateMany({
    where: { id: v.id, ...scope, status: 'CURRENT', expiry_incident_id: null },
    data: { expiry_incident_id: incident_id },
  });
  if (claimed.count !== 1) return 0;
  await tx.carrierAccount.update({
    where: { merchant_id_id: { merchant_id: scope.merchant_id, id: scope.account_id } },
    data: { status: 'EXPIRED' },
    select: { id: true },
  });
  const incident = { ...scope, version_id: v.id, incident_id, expires_at: v.expires_at as Date };
  await emitExpiry(tx, incident, at, false);
  // System action: status, version number and incident only, never the credential.
  await tx.auditLog.create({
    data: {
      merchant_id: scope.merchant_id,
      actor: 'system',
      action: 'carrier.credential.expired',
      entity_type: 'carrier_account',
      entity_id: scope.account_id,
      old_value: { status: from, version: v.version },
      new_value: { status: 'EXPIRED', version: v.version, incident_id },
    },
  });
  return 1;
}

async function resolve(tx: Tx, scope: Pair, v: Version, at: Date) {
  const incident_id = v.expiry_incident_id as string;
  // As in CAR-07: the worker handles rows independently, so the resolution waits until the
  // opening row is no longer queued; a later tick resolves it.
  const waiting = await tx.outboxEvent.count({
    where: {
      idempotency_key: expiryOpeningKey(scope.merchant_id, scope.account_id, incident_id),
      status: { in: [OutboxStatusEnum.PENDING, OutboxStatusEnum.PROCESSING] },
    },
  });
  if (waiting) return 0;
  const claimed = await tx.carrierCredentialVersion.updateMany({
    where: { id: v.id, ...scope, expiry_incident_id: incident_id, expiry_resolved_at: null },
    data: { expiry_resolved_at: at },
  });
  if (claimed.count !== 1) return 0;
  const incident = { ...scope, version_id: v.id, incident_id, expires_at: v.expires_at as Date };
  await emitExpiry(tx, incident, at, true);
  return 1;
}

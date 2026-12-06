import { Prisma } from '@prisma/client';
import type { PrismaService } from '../prisma/prisma.service';

type Db = PrismaService | Prisma.TransactionClient;
export type DueAttachment = {
  id: string;
  merchant_id: string;
  storage_key: string;
  storage_bucket: string;
  expires_at: Date;
  /** The database clock at this row's claim, written to `updated_at`: the settle's fence. */
  claimed_at: Date;
  reclaimed?: boolean;
};
export type DueIntent = {
  id: string;
  merchant_id: string;
  storage_key: string;
  storage_bucket: string;
  attempts: number;
};
/** Narrows a run to one merchant; only the integration spec sets it, the schedule never does. */
export type ClaimScope = { merchantId?: string };

/** A purge claim left unsettled this long (a crashed or failed run) may be claimed again (D-A4.3). */
export const PURGE_LEASE_MS = 30 * 60 * 1000;
/** An upload intent still PENDING this long after its reservation has no live request (D-A4.4). */
export const ABANDONED_UPLOAD_MS = 60 * 60 * 1000;
/** A rolled-back intent is left to its own request this long before the reconciler deletes again. */
export const ORPHAN_GRACE_MS = 10 * 60 * 1000;
/**
 * Hard deadline on the upload's PutObject (D-A4.4). The put starts after the intent is reserved, so
 * it has settled (stored or aborted) long before the intent can be taken as abandoned.
 */
export const UPLOAD_PUT_DEADLINE_MS = 5 * 60 * 1000;

const at = (instant: Date) => instant.toISOString();

/**
 * Claims up to `limit` expired ACTIVE attachments, and purge claims whose lease ran out, by moving
 * them to PURGING in one statement. Eligibility and the claim instant come from the database clock
 * at this statement (D-A4.3), so every batch gets a full lease. `FOR UPDATE SKIP LOCKED` keeps
 * concurrent runs on disjoint rows; the claim instant (milliseconds, so it survives the round trip
 * through a JS Date) written to `updated_at` is the fencing token the settle step checks.
 */
export function claimExpired(db: Db, limit: number, scope: ClaimScope = {}) {
  const merchant = scope.merchantId ?? null;
  return db.$queryRaw<DueAttachment[]>`
    WITH due AS (
      SELECT id, merchant_id, status FROM attachments
      WHERE ((status = 'ACTIVE' AND expires_at <= statement_timestamp())
         OR (status = 'PURGING'
           AND updated_at <= statement_timestamp() - ${PURGE_LEASE_MS}::integer * INTERVAL '1 millisecond'))
        AND (${merchant}::uuid IS NULL OR merchant_id = ${merchant}::uuid)
      ORDER BY expires_at, id
      LIMIT ${limit}
      FOR UPDATE SKIP LOCKED
    )
    UPDATE attachments AS a
    SET status = 'PURGING', updated_at = date_trunc('milliseconds', clock_timestamp())
    FROM due WHERE a.id = due.id AND a.merchant_id = due.merchant_id
    RETURNING a.id::text AS id, a.merchant_id::text AS merchant_id, a.storage_key,
      a.storage_bucket, a.expires_at, a.updated_at AS claimed_at, due.status = 'PURGING' AS reclaimed`;
}

/** User and retention claims compete for the same ACTIVE row and settle with the same fence. */
export function claimConfirmed(db: Db, merchantId: string, id: string, claimId?: string) {
  const target = claimId
    ? Prisma.sql`entity_type = 'CLAIM' AND entity_id = ${claimId} AND deleted_at IS NULL`
    : Prisma.sql`entity_type = 'RETURN'`;
  return db.$queryRaw<{ claimed_at: Date }[]>`
    UPDATE attachments SET status = 'PURGING', updated_at = date_trunc('milliseconds', clock_timestamp())
    WHERE id = ${id}::uuid AND merchant_id = ${merchantId}::uuid
      AND ${target} AND status = 'ACTIVE'
    RETURNING updated_at AS claimed_at`;
}

/** DELETED only while this run's claim still holds; 0 when a later claim superseded it. */
export function markPurged(db: Db, row: Pick<DueAttachment, 'id' | 'merchant_id' | 'claimed_at'>) {
  return db.$executeRaw`
    UPDATE attachments SET status = 'DELETED', deleted_at = CURRENT_TIMESTAMP,
      updated_at = CURRENT_TIMESTAMP
    WHERE id = ${row.id}::uuid AND merchant_id = ${row.merchant_id}::uuid
      AND status = 'PURGING' AND updated_at = ${at(row.claimed_at)}::timestamptz`;
}

/**
 * Claims abandoned PENDING upload intents and ORPHANED intents past their grace period, judged by
 * the database clock. The claim makes the intent ORPHANED, so a late commit of its upload fails its
 * own finalize (UPLOAD_EXPIRED, which deletes the object it wrote) and never owns the object; it
 * bumps `attempts` (the fencing token) and records UPLOAD_FAILED when no code was recorded, so a
 * keyed replay ends as a failed key instead of waiting forever.
 */
export function claimOrphans(db: Db, limit: number, scope: ClaimScope = {}) {
  const merchant = scope.merchantId ?? null;
  return db.$queryRaw<DueIntent[]>`
    WITH due AS (
      SELECT id, merchant_id FROM attachment_orphan_cleanups
      WHERE ((status = 'PENDING'
           AND created_at <= statement_timestamp() - ${ABANDONED_UPLOAD_MS}::integer * INTERVAL '1 millisecond')
         OR (status = 'ORPHANED'
           AND updated_at <= statement_timestamp() - ${ORPHAN_GRACE_MS}::integer * INTERVAL '1 millisecond'))
        AND (${merchant}::uuid IS NULL OR merchant_id = ${merchant}::uuid)
      ORDER BY updated_at, id
      LIMIT ${limit}
      FOR UPDATE SKIP LOCKED
    )
    UPDATE attachment_orphan_cleanups AS c
    SET status = 'ORPHANED', attempts = c.attempts + 1, updated_at = clock_timestamp(),
      error_code = COALESCE(c.error_code, 'UPLOAD_FAILED')
    FROM due WHERE c.id = due.id AND c.merchant_id = due.merchant_id
    RETURNING c.id::text AS id, c.merchant_id::text AS merchant_id, c.storage_key,
      c.storage_bucket, c.attempts`;
}

/** True when an attachment that is not DELETED still references the intent's object. */
export async function objectOwned(db: Db, row: DueIntent) {
  const [hit] = await db.$queryRaw<{ id: string }[]>`
    SELECT id::text AS id FROM attachments
    WHERE merchant_id = ${row.merchant_id}::uuid AND storage_bucket = ${row.storage_bucket}
      AND storage_key = ${row.storage_key} AND status <> 'DELETED'
    LIMIT 1`;
  return Boolean(hit);
}

/** Closes the intent only while this run's claim (its attempt) still holds. */
export function closeIntent(db: Db, row: DueIntent) {
  return db.$executeRaw`
    UPDATE attachment_orphan_cleanups SET status = 'DONE', updated_at = CURRENT_TIMESTAMP
    WHERE id = ${row.id}::uuid AND merchant_id = ${row.merchant_id}::uuid
      AND status = 'ORPHANED' AND attempts = ${row.attempts}`;
}

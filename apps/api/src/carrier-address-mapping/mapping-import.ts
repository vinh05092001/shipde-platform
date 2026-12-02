import { randomUUID } from 'node:crypto';
import { Prisma, type PrismaClient } from '@prisma/client';
import {
  MappingSnapshotError,
  parseMappingSnapshot,
  type ParsedSnapshot,
  type SnapshotProvenance,
} from './mapping-snapshot';

/**
 * All-or-nothing import of a validated snapshot as a new mapping version (FEAT-ADR-02 Slice A2,
 * D9). Versions stay append-only; the only change to an existing row is ending the carrier's
 * open-ended version at the start of its successor, and only when that start is still ahead.
 */
export interface ImportOutcome {
  status: 'IMPORTED' | 'UNCHANGED';
  versionId: string;
  carrierCode: string;
  version: string;
  entryCount: number;
  /** Label of the open-ended version this import ended at its own effective_from, if any. */
  superseded: string | null;
}

type Tx = Prisma.TransactionClient;

/**
 * READ COMMITTED, whatever the database default: each statement after the lock sees every import
 * committed before it. Under REPEATABLE READ the snapshot would be taken by the lock statement
 * itself, before a queued import commits, and two overlapping versions could both be written.
 */
export const TX_OPTIONS = {
  maxWait: 10_000,
  timeout: 120_000,
  isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted,
} as const;
/**
 * A new version starts at least this long after the database clock read under the lock. It is
 * longer than the transaction can live (`maxWait` + `timeout`), so a version always commits
 * before its start, and it absorbs clock skew between the database and API hosts (D9).
 */
export const MIN_LEAD_MS = 10 * 60_000;
const INSERT_CHUNK = 5_000;

/** One import per carrier at a time, so the overlap check and the insert see the same versions. */
async function lockCarrier(tx: Tx, carrierCode: string): Promise<void> {
  const key = `carrier_address_mapping_import:${carrierCode}`;
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${key}))`;
}

/** The database clock now, not the transaction start, so a lock wait is counted. */
async function databaseNow(tx: Tx): Promise<Date> {
  const [row] = await tx.$queryRaw<{ now: Date }[]>`SELECT clock_timestamp() AS now`;
  return row.now;
}

/**
 * Returns the open-ended version to end at the new start, or null when nothing overlaps. Any other
 * overlap is rejected. The caller has already required the new start to be in the future, so
 * ending the predecessor there changes no instant that could have been resolved (D9).
 */
async function checkOverlap(tx: Tx, parsed: ParsedSnapshot) {
  const overlapping = await tx.carrierAddressMappingVersion.findMany({
    where: {
      carrierCode: parsed.carrierCode,
      ...(parsed.effectiveTo ? { effectiveFrom: { lt: parsed.effectiveTo } } : {}),
      OR: [{ effectiveTo: null }, { effectiveTo: { gt: parsed.effectiveFrom } }],
    },
    select: { id: true, version: true, effectiveFrom: true, effectiveTo: true },
    take: 2,
  });
  if (overlapping.length === 0) return null;
  const [only] = overlapping;
  if (
    overlapping.length === 1 &&
    only.effectiveTo === null &&
    only.effectiveFrom.getTime() < parsed.effectiveFrom.getTime()
  ) {
    return only;
  }
  throw new MappingSnapshotError('OVERLAPPING_RANGE', 'effective_from');
}

async function writeVersion(tx: Tx, parsed: ParsedSnapshot, versionId: string): Promise<void> {
  await tx.carrierAddressMappingVersion.create({
    data: {
      id: versionId,
      carrierCode: parsed.carrierCode,
      version: parsed.version,
      effectiveFrom: parsed.effectiveFrom,
      effectiveTo: parsed.effectiveTo,
      source: parsed.source,
      evidenceRef: parsed.evidenceRef,
    },
  });
  for (let i = 0; i < parsed.entries.length; i += INSERT_CHUNK) {
    await tx.carrierAddressMapping.createMany({
      data: parsed.entries.slice(i, i + INSERT_CHUNK).map((entry) => ({
        versionId,
        level: entry.level,
        canonicalCode: entry.canonicalCode,
        carrierIdentifier: entry.carrierIdentifier,
      })),
    });
  }
}

/**
 * Validates the whole file first, then checks and writes in one transaction under a per-carrier
 * lock, so a rejected or failed import leaves every version and every resolution as it was.
 * The same file again (same carrier, label and checksum) is UNCHANGED; a reused label with other
 * content is VERSION_EXISTS. A new version must start at least MIN_LEAD_MS after the database
 * clock (or `now`), so it commits before any instant it changes can be resolved.
 */
export async function importMappingSnapshot(
  prisma: PrismaClient,
  bytes: Uint8Array,
  provenance: SnapshotProvenance,
  now?: Date
): Promise<ImportOutcome> {
  const parsed = parseMappingSnapshot(bytes, provenance);
  const outcome = (
    status: ImportOutcome['status'],
    versionId: string,
    superseded = null as string | null
  ) => ({
    status,
    versionId,
    carrierCode: parsed.carrierCode,
    version: parsed.version,
    entryCount: parsed.entries.length,
    superseded,
  });
  return prisma.$transaction(async (tx) => {
    await lockCarrier(tx, parsed.carrierCode);
    const same = await tx.carrierAddressMappingVersion.findUnique({
      where: { carrierCode_version: { carrierCode: parsed.carrierCode, version: parsed.version } },
      select: { id: true, evidenceRef: true },
    });
    if (same) {
      // Carrier, label and checksum identify the content; the stored source stays as first given.
      if (same.evidenceRef === parsed.evidenceRef) {
        return outcome('UNCHANGED', same.id);
      }
      throw new MappingSnapshotError('VERSION_EXISTS', 'version');
    }
    // Read the clock after the lock wait, so a queued import cannot start at an instant that
    // passed while it waited.
    const clock = now ?? (await databaseNow(tx));
    if (parsed.effectiveFrom.getTime() < clock.getTime() + MIN_LEAD_MS) {
      throw new MappingSnapshotError('NOT_FUTURE', 'effective_from');
    }
    const predecessor = await checkOverlap(tx, parsed);
    if (predecessor) {
      // Conditional on the row still being open-ended; the carrier lock makes this the only writer.
      const ended = await tx.carrierAddressMappingVersion.updateMany({
        where: { id: predecessor.id, effectiveTo: null },
        data: { effectiveTo: parsed.effectiveFrom },
      });
      if (ended.count !== 1) throw new MappingSnapshotError('OVERLAPPING_RANGE', 'effective_from');
    }
    const versionId = randomUUID();
    await writeVersion(tx, parsed, versionId);
    return outcome('IMPORTED', versionId, predecessor?.version ?? null);
  }, TX_OPTIONS);
}

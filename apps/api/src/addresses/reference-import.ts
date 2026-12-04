import { randomUUID } from 'node:crypto';
import { Prisma, type PrismaClient } from '@prisma/client';
import { parseReferenceDataset, type Provenance } from './reference-dataset';
import type { UnitLevel } from './reference-units';

/**
 * Provenance-checked import and activation of administrative reference versions
 * (FEAT-ADR-01 Slice A3). Versions are immutable; exactly one is ACTIVE once any exists.
 */
export interface ImportOutcome {
  status: 'IMPORTED' | 'UNCHANGED';
  versionId: string;
  label: string;
  active: boolean;
}

type Tx = Prisma.TransactionClient;

const LEVEL_ORDER: readonly UnitLevel[] = ['PROVINCE', 'DISTRICT', 'WARD'];
const TX_OPTIONS = { maxWait: 10_000, timeout: 120_000 } as const;
/** Tries of one activation transaction that PostgreSQL aborted as a deadlock or conflict. */
export const ACTIVATION_ATTEMPTS = 3;

/** 40P01 deadlock, 40001 serialization failure, as the driver code or Prisma's (P2034, P2010). */
export function isAbortedActivation(error: unknown): boolean {
  const e = error as { code?: unknown; meta?: { code?: unknown } } | null;
  return [e?.code, e?.meta?.code].some((code) =>
    ['40P01', '40001', 'P2034'].includes(String(code))
  );
}

/**
 * Runs an activation transaction again when PostgreSQL aborts it (40P01, 40001). Lock order: an
 * activation takes the advisory lock, updates the ACTIVE row, then its target. A write holds a
 * share lock only on the row that was ACTIVE when it locked it (AddressReferenceStore.held), so
 * the activation can wait for a write but never the other way round, and a deadlock is not
 * expected; this retry keeps the operator's activation from failing if one happens anyway (D15.3).
 */
async function retried<T>(run: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await run();
    } catch (error) {
      if (attempt >= ACTIVATION_ATTEMPTS || !isAbortedActivation(error)) throw error;
    }
  }
}

async function lockActivation(tx: Tx): Promise<void> {
  // Serializes activations; the partial unique index still guarantees a single ACTIVE row.
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('address_reference_activation'))`;
}

async function activateWithin(tx: Tx, versionId: string): Promise<void> {
  await lockActivation(tx);
  await tx.addressReferenceVersion.updateMany({
    where: { status: 'ACTIVE', id: { not: versionId } },
    data: { status: 'INACTIVE' },
  });
  await tx.addressReferenceVersion.update({
    where: { id: versionId },
    data: { status: 'ACTIVE', activated_at: new Date() },
  });
}

async function existing(prisma: PrismaClient, sha256: string): Promise<ImportOutcome | null> {
  const row = await prisma.addressReferenceVersion.findUnique({
    where: { sha256 },
    select: { id: true, label: true, status: true },
  });
  return (
    row && {
      status: 'UNCHANGED',
      versionId: row.id,
      label: row.label,
      active: row.status === 'ACTIVE',
    }
  );
}

/**
 * Validates the whole file first, then writes the version, its units and the activation in one
 * transaction, so a failure at any point leaves the previous active version in place. The same
 * file (same SHA-256) never creates a second version and does not change which version is active.
 */
export async function importReferenceDataset(
  prisma: PrismaClient,
  bytes: Uint8Array,
  provenance: Provenance
): Promise<ImportOutcome> {
  const parsed = parseReferenceDataset(bytes, provenance);
  const already = await existing(prisma, parsed.sha256);
  if (already) return already;

  const versionId = randomUUID();
  try {
    await retried(() =>
      prisma.$transaction(async (tx) => {
        await tx.addressReferenceVersion.create({
          data: {
            id: versionId,
            label: parsed.label,
            source: provenance.source,
            dataset_version: provenance.datasetVersion,
            sha256: parsed.sha256,
            province_count: parsed.counts.PROVINCE,
            district_count: parsed.counts.DISTRICT,
            ward_count: parsed.counts.WARD,
            status: 'INACTIVE',
            imported_by: provenance.importer,
          },
        });
        // Parents before children so the same-version parent key holds after every statement.
        for (const level of LEVEL_ORDER) {
          const rows = parsed.units.filter((unit) => unit.level === level);
          if (!rows.length) continue;
          await tx.addressReferenceUnit.createMany({
            data: rows.map((unit) => ({
              version_id: versionId,
              code: unit.code,
              level: unit.level,
              unit_type: unit.type,
              name: unit.name,
              parent_code: unit.parent,
              aliases: [...(unit.aliases ?? [])],
            })),
          });
        }
        await activateWithin(tx, versionId);
      }, TX_OPTIONS)
    );
  } catch (error) {
    // A concurrent import of the same file won the unique sha256 key: report its version.
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      const winner = await existing(prisma, parsed.sha256);
      if (winner) return winner;
    }
    throw error;
  }
  return { status: 'IMPORTED', versionId, label: parsed.label, active: true };
}

/** Makes an imported version the only active one, e.g. to roll back to a previous release. */
export async function activateReferenceVersion(
  prisma: PrismaClient,
  label: string
): Promise<{ versionId: string; changed: boolean }> {
  return retried(() =>
    prisma.$transaction(async (tx) => {
      await lockActivation(tx);
      const target = await tx.addressReferenceVersion.findUnique({
        where: { label },
        select: { id: true, status: true },
      });
      if (!target) throw new Error('REFERENCE_VERSION_NOT_FOUND');
      if (target.status === 'ACTIVE') return { versionId: target.id, changed: false };
      await activateWithin(tx, target.id);
      return { versionId: target.id, changed: true };
    }, TX_OPTIONS)
  );
}

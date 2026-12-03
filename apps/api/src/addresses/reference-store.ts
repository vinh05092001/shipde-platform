import { Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { REFERENCE_UNITS, REFERENCE_VERSION, type ReferenceUnit } from './reference-units';

export interface ReferenceSet {
  version: string;
  units: readonly ReferenceUnit[];
}

/** Used only until the first dataset import activates a version (decision D11). */
export const SEED_REFERENCE: ReferenceSet = { version: REFERENCE_VERSION, units: REFERENCE_UNITS };

/** The tables the store reads: the root client, or the caller's open transaction. */
export type ReferenceReader = Pick<
  Prisma.TransactionClient,
  'addressReferenceVersion' | 'addressReferenceUnit'
>;

/** The open transaction of a write that stores canonical codes. */
export type ReferenceWriter = ReferenceReader & Pick<Prisma.TransactionClient, '$queryRaw'>;

/**
 * Holds the active reference version for the rest of the writing transaction (FEAT-ADR-01 D12.2).
 * Activation updates this row's status, so it waits for every writer holding the share lock; a
 * writer that comes after an activation sees the new version. Under READ COMMITTED the next
 * statement sees the activation that committed while this one waited. Under REPEATABLE READ an
 * activation committed after the snapshot makes this statement fail with a serialization error
 * (40001), and the snapshot transaction retries on a fresh snapshot. Call it after every other
 * lock of the write and read the version right after, on the same transaction.
 */
export async function holdActiveReference(tx: Pick<Prisma.TransactionClient, '$queryRaw'>) {
  await tx.$queryRaw`
    SELECT id FROM address_reference_versions WHERE status = 'ACTIVE' FOR SHARE`;
}

/**
 * Supplies the matcher with the active reference version (FEAT-ADR-01 Slice A3). Versions are
 * immutable, so the units of one version are loaded once and reused until another is activated.
 * A caller holding an interactive transaction passes it as `db`: a root-client query while the
 * transaction holds the pool's only connection would wait for itself (FEAT-ADR-01 A2).
 */
@Injectable()
export class AddressReferenceStore {
  private cached: { id: string; set: ReferenceSet } | null = null;

  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  async active(db: ReferenceReader = this.prisma): Promise<ReferenceSet> {
    const version = await db.addressReferenceVersion.findFirst({
      where: { status: 'ACTIVE' },
      select: { id: true, label: true },
    });
    if (!version) return SEED_REFERENCE;
    if (this.cached?.id === version.id) return this.cached.set;
    // Bounded by the importer's MAX_DATASET_UNITS cap on every version.
    const rows = await db.addressReferenceUnit.findMany({
      where: { version_id: version.id },
      orderBy: { code: 'asc' },
    });
    const set: ReferenceSet = {
      version: version.label,
      units: rows.map((row) => ({
        code: row.code,
        level: row.level as ReferenceUnit['level'],
        type: row.unit_type,
        name: row.name,
        parent: row.parent_code,
        aliases: row.aliases,
      })),
    };
    this.cached = { id: version.id, set };
    return set;
  }
}

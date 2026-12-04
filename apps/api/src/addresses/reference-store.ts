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
export type ReferenceWriter = ReferenceReader &
  Pick<Prisma.TransactionClient, '$queryRaw' | '$executeRaw'>;

/** How often a write re-reads the active version that changed while it waited (D15.3). */
export const HOLD_ATTEMPTS = 3;

/** A store that holds and returns the version a write matches against (D15.3). */
export interface ReferenceHolder {
  held(tx: ReferenceWriter): Promise<ReferenceSet>;
}

type VersionRow = { id: string; label: string; status: string };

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
    return version ? this.load(db, version) : SEED_REFERENCE;
  }

  /**
   * The active version for a write that stores or reports canonical codes, held to the end of its
   * transaction `tx` (FEAT-ADR-01 D12.2, D15.3). The id is read first, then that exact row is
   * locked FOR SHARE by id: a locking read returns the row's latest committed version, so an
   * activation that committed while this one waited shows as a status that is no longer ACTIVE,
   * and the write reads the new id and locks it instead (a status filter would skip the row and
   * leave the newer version unlocked). Activation updates the old ACTIVE row, so it waits for this
   * commit. Under REPEATABLE READ an activation committed after the snapshot fails the locking read
   * with 40001, which the caller's snapshot retry handles. Call it after every other lock of the
   * write; the units are those of the locked id. With no active version the seed answers and
   * nothing is locked; seed codes are never stored (D11.7).
   *
   * Each locking read runs in a savepoint. A row found no longer ACTIVE is let go with ROLLBACK TO
   * SAVEPOINT, which in PostgreSQL releases the row lock taken inside it, so the write only ever
   * holds the lock of the row that is ACTIVE when locked. An activation updates the ACTIVE row
   * first and its target second, so it can wait for a write but a write never holds the target it
   * still has to update: no deadlock with a rollback to an older version (D15.3 round 5).
   */
  async held(tx: ReferenceWriter): Promise<ReferenceSet> {
    for (let attempt = 0; attempt < HOLD_ATTEMPTS; attempt++) {
      const head = await tx.addressReferenceVersion.findFirst({
        where: { status: 'ACTIVE' },
        select: { id: true },
      });
      if (!head) return SEED_REFERENCE;
      await tx.$executeRaw`SAVEPOINT address_reference_hold`;
      const [row] = await tx.$queryRaw<VersionRow[]>`
        SELECT id::text AS id, label, status FROM address_reference_versions
        WHERE id = ${head.id}::uuid FOR SHARE`;
      if (row?.id === head.id && row.status === 'ACTIVE') {
        await tx.$executeRaw`RELEASE SAVEPOINT address_reference_hold`;
        return this.load(tx, row);
      }
      // Lets go of the share lock on a version that is no longer active.
      await tx.$executeRaw`ROLLBACK TO SAVEPOINT address_reference_hold`;
      await tx.$executeRaw`RELEASE SAVEPOINT address_reference_hold`;
    }
    throw new Error('the active address reference version kept changing');
  }

  private async load(
    db: ReferenceReader,
    version: { id: string; label: string }
  ): Promise<ReferenceSet> {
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

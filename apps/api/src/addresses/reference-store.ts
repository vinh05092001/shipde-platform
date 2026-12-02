import { Inject, Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { REFERENCE_UNITS, REFERENCE_VERSION, type ReferenceUnit } from './reference-units';

export interface ReferenceSet {
  version: string;
  units: readonly ReferenceUnit[];
}

/** Used only until the first dataset import activates a version (decision D11). */
export const SEED_REFERENCE: ReferenceSet = { version: REFERENCE_VERSION, units: REFERENCE_UNITS };

/**
 * Supplies the matcher with the active reference version (FEAT-ADR-01 Slice A3). Versions are
 * immutable, so the units of one version are loaded once and reused until another is activated.
 */
@Injectable()
export class AddressReferenceStore {
  private cached: { id: string; set: ReferenceSet } | null = null;

  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  async active(): Promise<ReferenceSet> {
    const version = await this.prisma.addressReferenceVersion.findFirst({
      where: { status: 'ACTIVE' },
      select: { id: true, label: true },
    });
    if (!version) return SEED_REFERENCE;
    if (this.cached?.id === version.id) return this.cached.set;
    // Bounded by the importer's MAX_DATASET_UNITS cap on every version.
    const rows = await this.prisma.addressReferenceUnit.findMany({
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

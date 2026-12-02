import { Inject, Injectable } from '@nestjs/common';
import type { CarrierAddressLevelEnum } from '@prisma/client';
import type { CarrierAddressResolution } from '@shipde/contracts';
import { PrismaService } from '../prisma/prisma.service';
import { buildResolution } from './resolution';
import type { ResolveQuery } from './resolve-query';

/** Reads platform reference data only; no tenant-owned rows are involved (D2). */
@Injectable()
export class CarrierAddressMappingService {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  async resolve(query: ResolveQuery): Promise<CarrierAddressResolution> {
    // Effective version: the carrier's latest start at or before `at` whose range still covers it.
    // (carrier_code, effective_from) is unique, so the choice is deterministic (D4).
    const version = await this.prisma.carrierAddressMappingVersion.findFirst({
      where: {
        carrierCode: query.carrierCode,
        effectiveFrom: { lte: query.at },
        OR: [{ effectiveTo: null }, { effectiveTo: { gt: query.at } }],
      },
      orderBy: { effectiveFrom: 'desc' },
      select: { id: true, version: true, effectiveFrom: true, effectiveTo: true, source: true },
    });
    if (!version) return buildResolution(query, null, []);
    const wanted: { level: CarrierAddressLevelEnum; canonicalCode: string }[] = [
      { level: 'PROVINCE', canonicalCode: query.province },
    ];
    if (query.district !== null) wanted.push({ level: 'DISTRICT', canonicalCode: query.district });
    if (query.ward !== null) wanted.push({ level: 'WARD', canonicalCode: query.ward });
    // At most three rows: one per requested level, by the (version, level, code) unique key.
    const entries = await this.prisma.carrierAddressMapping.findMany({
      where: { versionId: version.id, OR: wanted },
      select: { level: true, canonicalCode: true, carrierIdentifier: true },
      take: wanted.length,
    });
    return buildResolution(query, version, entries);
  }
}

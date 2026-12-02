import { Inject, Injectable } from '@nestjs/common';
import type { CarrierAddressLevelEnum, Prisma } from '@prisma/client';
import type { CarrierAddressResolution } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { PrismaService } from '../prisma/prisma.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { RbacService } from '../rbac/rbac.service';
import { readActorPermissions } from './read-actor';
import { buildResolution } from './resolution';
import type { ResolveQuery } from './resolve-query';

/** Resolution feeds order creation and quoting, so the order capability gates it (D6). */
export const CARRIER_ADDRESS_RESOLVE_PERMISSION = 'order:view_create';

/** Reads platform reference data only; no tenant-owned rows are involved (D2). */
@Injectable()
export class CarrierAddressMappingService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(RbacService) private readonly rbac: RbacService
  ) {}

  /**
   * Re-authorizes the actor in the session's shop and reads the mapping in one snapshot, so a user
   * moved to another shop between the guard and the read cannot use that shop's role (D6).
   * Ordinary reads only: this GET takes no row locks.
   */
  async resolve(actor: ActorContext, query: ResolveQuery): Promise<CarrierAddressResolution> {
    return this.prisma.$transaction(
      async (tx) => {
        const permSet = await readActorPermissions(tx, this.rbac, actor);
        if (!permSet.has(CARRIER_ADDRESS_RESOLVE_PERMISSION)) {
          throw new CanonicalApiException(
            403,
            'FORBIDDEN',
            'Bạn không có quyền tra cứu mã địa chỉ'
          );
        }
        return readResolution(tx, query);
      },
      { isolationLevel: 'RepeatableRead' }
    );
  }
}

/**
 * Reads the resolution in the caller's transaction. Shared by the guarded route and the A2 import
 * integration spec, which checks that an imported version resolves as stored.
 */
export async function readResolution(
  tx: Prisma.TransactionClient,
  query: ResolveQuery
): Promise<CarrierAddressResolution> {
  // Effective version: the carrier's latest start at or before `at` whose range still covers it.
  // (carrier_code, effective_from) is unique, so the choice is deterministic (D4).
  const version = await tx.carrierAddressMappingVersion.findFirst({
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
  const entries = await tx.carrierAddressMapping.findMany({
    where: { versionId: version.id, OR: wanted },
    select: { level: true, canonicalCode: true, carrierIdentifier: true },
    take: wanted.length,
  });
  return buildResolution(query, version, entries);
}

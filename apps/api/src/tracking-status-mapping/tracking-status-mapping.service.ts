import { Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { TrackingStatusResolution } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { PrismaService } from '../prisma/prisma.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { RbacService } from '../rbac/rbac.service';
import type { StatusResolveQuery } from './resolve-query';
import { mapTrackingStatus, type StatusMappingVersion } from './status-mapper';

/** Canonical tracking is read by whoever tracks shipments and works exceptions (D6). */
export const TRACKING_STATUS_RESOLVE_PERMISSION = 'shipment:track_exceptions';

/** Reads platform reference data only; no tenant-owned rows are involved (D1). */
@Injectable()
export class TrackingStatusMappingService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(RbacService) private readonly rbac: RbacService
  ) {}

  /**
   * Re-authorizes the actor in the session's shop and reads the mapping in one snapshot, so a user
   * moved to another shop or role between the guard and the read cannot use the old grant (D6).
   */
  async resolve(actor: ActorContext, query: StatusResolveQuery): Promise<TrackingStatusResolution> {
    return this.prisma.$transaction(
      async (tx) => {
        const { permSet } = await this.rbac.lockAndAuthorizeActor(tx, actor, []);
        if (!permSet.has(TRACKING_STATUS_RESOLVE_PERMISSION)) {
          throw new CanonicalApiException(
            403,
            'FORBIDDEN',
            'Bạn không có quyền tra cứu trạng thái vận chuyển'
          );
        }
        return mapTrackingStatus(await this.read(tx, query), query);
      },
      { isolationLevel: 'RepeatableRead' }
    );
  }

  /** Loads the carrier's version in force at `at` and only the entry for the exact raw key. */
  private async read(
    tx: Prisma.TransactionClient,
    query: StatusResolveQuery
  ): Promise<StatusMappingVersion[]> {
    // (carrier_code, effective_from) is unique, so the latest start at or before `at` is one row.
    const version = await tx.trackingStatusMappingVersion.findFirst({
      where: { carrierCode: query.carrierCode, effectiveFrom: { lte: query.at } },
      orderBy: { effectiveFrom: 'desc' },
      select: { id: true, version: true, effectiveFrom: true },
    });
    if (!version) return [];
    const entry = await tx.trackingStatusMapping.findUnique({
      where: { versionId_rawStatus: { versionId: version.id, rawStatus: query.rawStatus } },
      select: { canonicalStatus: true },
    });
    const entries = new Map<string, string>();
    if (entry) entries.set(query.rawStatus, entry.canonicalStatus);
    return [{ version: version.version, effectiveFrom: version.effectiveFrom, entries }];
  }
}

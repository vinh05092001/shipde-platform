import { Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { TrackingStatusResolution } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { PrismaService } from '../prisma/prisma.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { RbacService, isUserActiveStatus } from '../rbac/rbac.service';
import { isSessionExpired } from '../session/session.service';
import type { StatusResolveQuery } from './resolve-query';
import { mapTrackingStatus, type StatusMappingVersion } from './status-mapper';

/** Canonical tracking is read by whoever tracks shipments and works exceptions (D6). */
export const TRACKING_STATUS_RESOLVE_PERMISSION = 'shipment:track_exceptions';
const FIRST_STORABLE_INSTANT = Date.parse('0001-01-01T00:00:00.000Z');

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
   * Read-only: ordinary reads, no FOR UPDATE locks that would contend with role changes.
   */
  async resolve(actor: ActorContext, query: StatusResolveQuery): Promise<TrackingStatusResolution> {
    return this.prisma.$transaction(
      async (tx) => {
        await this.recheckActor(tx, actor);
        return mapTrackingStatus(await this.read(tx, query), query);
      },
      { isolationLevel: 'RepeatableRead' }
    );
  }

  /** Session, user and grant as of this snapshot, with every rule the session guard applies. */
  private async recheckActor(tx: Prisma.TransactionClient, actor: ActorContext): Promise<void> {
    const session = actor.sessionId
      ? await tx.deviceSession.findFirst({
          where: { id: actor.sessionId, user_id: actor.userId, merchant_id: actor.merchantId },
          select: { status: true, is_revoked: true, expires_at: true, last_active_at: true },
        })
      : null;
    if (
      !session ||
      session.status !== 'ACTIVE' ||
      session.is_revoked ||
      isSessionExpired(session, new Date())
    ) {
      throw new CanonicalApiException(
        401,
        'SESSION_INVALID',
        'Phiên làm việc đã hết hạn hoặc bị thu hồi',
        false,
        'LOGIN'
      );
    }
    const user = await tx.user.findUnique({
      where: { id: actor.userId },
      select: { status: true, merchant_id: true, role: true, custom_role_id: true },
    });
    const forbidden = () =>
      new CanonicalApiException(
        403,
        'FORBIDDEN',
        'Bạn không có quyền tra cứu trạng thái vận chuyển'
      );
    if (!user || !isUserActiveStatus(user.status) || user.merchant_id !== actor.merchantId) {
      throw forbidden();
    }
    const perms = await this.rbac.getActorPermissions(
      { ...actor, role: user.role, customRoleId: user.custom_role_id ?? undefined },
      tx
    );
    if (!perms.includes(TRACKING_STATUS_RESOLVE_PERMISSION)) throw forbidden();
  }

  /** Loads the carrier's version in force at `at` and only the entry for the exact raw key. */
  private async read(
    tx: Prisma.TransactionClient,
    query: StatusResolveQuery
  ): Promise<StatusMappingVersion[]> {
    // PostgreSQL has no year 0000 in ISO input, so no version starts before 0001: an earlier
    // instant precedes every version (NO_EFFECTIVE_VERSION) and is never sent to the database.
    if (query.at.getTime() < FIRST_STORABLE_INSTANT) return [];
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

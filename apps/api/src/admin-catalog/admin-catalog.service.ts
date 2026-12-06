import { Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { CanonicalApiException } from '../auth/auth.service';
import { readLiveCatalogRevision } from '../carrier-catalog/live-revision';
import { PrismaService } from '../prisma/prisma.service';
import { isUserActiveStatus } from '../rbac/rbac.service';
import { inactivityThreshold } from '../session/session.service';
import { REVISION_LIMIT, revisionPage, summarizeRevisions } from './catalog-revisions';

export type PlatformActor = { userId: string; sessionId: string };

export function sessionInvalid() {
  return new CanonicalApiException(
    401,
    'SESSION_INVALID',
    'Phiên đăng nhập đã hết hạn hoặc bị thu hồi',
    false,
    'LOGIN'
  );
}

function forbidden() {
  return new CanonicalApiException(
    403,
    'FORBIDDEN',
    'Chỉ quản trị viên nền tảng mới quản lý được danh mục tham chiếu'
  );
}

/**
 * D1: ordinary reads (no FOR UPDATE) of the session and user inside the caller's transaction. The session
 * rules match SessionService: ACTIVE, not revoked, not past expiry or the inactivity limit.
 */
export async function authorizeOperator(tx: Prisma.TransactionClient, actor: PlatformActor) {
  const now = new Date();
  const session = await tx.deviceSession.findFirst({
    where: {
      id: actor.sessionId,
      user_id: actor.userId,
      status: 'ACTIVE',
      is_revoked: false,
      expires_at: { gt: now },
      last_active_at: { gt: inactivityThreshold(now) },
    },
    select: { id: true },
  });
  if (!session) throw sessionInvalid();
  const user = await tx.user.findUnique({
    where: { id: actor.userId },
    select: { role: true, status: true, merchant_id: true },
  });
  const admin =
    user?.role === 'PLATFORM_ADMIN' && user.merchant_id === null && isUserActiveStatus(user.status);
  if (!admin) throw forbidden();
}

/** Platform commands serialize with a suspension or role change, following FEAT-ADM-02 D10. */
export async function authorizeCatalogWrite(tx: Prisma.TransactionClient, actor: PlatformActor) {
  await tx.$queryRaw`SELECT id FROM users WHERE id = ${actor.userId}::uuid FOR SHARE`;
  await authorizeOperator(tx, actor);
}

/** Read-only carrier catalog revision inventory for Ship Dễ platform operators (FEAT-ADM-01 A1). */
@Injectable()
export class AdminCatalogService {
  constructor(@Inject(PrismaService) private readonly db: PrismaService) {}

  /** Database failures propagate unchanged: the module filter logs their class and answers 503. */
  async listRevisions(actor: PlatformActor) {
    // D2: one snapshot, so the role check, the revision list and every count agree.
    return this.db.$transaction((tx) => this.read(tx, actor), {
      isolationLevel: 'RepeatableRead',
    });
  }

  private async read(tx: Prisma.TransactionClient, actor: PlatformActor) {
    await authorizeOperator(tx, actor);
    const liveRevision = await readLiveCatalogRevision(tx);
    // D3: every revision present in any catalog table, newest identifier first, bounded.
    const rows = await tx.$queryRaw<Array<{ catalog_revision: unknown }>>`
      SELECT catalog_revision FROM (
        SELECT catalog_revision FROM carriers
        UNION SELECT catalog_revision FROM carrier_services
        UNION SELECT catalog_revision FROM canonical_status_references
        UNION SELECT catalog_revision FROM fee_component_references
        UNION SELECT catalog_revision FROM catalog_compatibility_mappings
      ) AS revisions
      ORDER BY catalog_revision DESC
      LIMIT ${REVISION_LIMIT + 1}`;
    const { revisions, truncated } = revisionPage(rows);
    const empty = { carriers: [], services: [], statuses: [], fee_components: [], mappings: [] };
    const groups =
      revisions.length === 0
        ? { ...empty, unmapped_mappings: [] }
        : await this.count(tx, revisions);
    const data = summarizeRevisions(revisions, groups, liveRevision);
    return { data, liveRevision, truncated };
  }

  /** D4: row counts for exactly the listed revisions; never an empty IN list. */
  private async count(tx: Prisma.TransactionClient, revisions: string[]) {
    const where = { catalogRevision: { in: revisions } };
    const by: ['catalogRevision'] = ['catalogRevision'];
    const _count = { _all: true } as const;
    const [carriers, services, statuses, fee_components, mappings, unmapped_mappings] =
      await Promise.all([
        tx.carrier.groupBy({ by, where, _count }),
        tx.carrierService.groupBy({ by, where, _count }),
        tx.canonicalStatusReference.groupBy({ by, where, _count }),
        tx.feeComponentReference.groupBy({ by, where, _count }),
        tx.catalogCompatibilityMapping.groupBy({ by, where, _count }),
        tx.catalogCompatibilityMapping.groupBy({
          by,
          where: { ...where, disposition: 'UNMAPPED' },
          _count,
        }),
      ]);
    return { carriers, services, statuses, fee_components, mappings, unmapped_mappings };
  }
}

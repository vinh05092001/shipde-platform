import { Inject, Injectable } from '@nestjs/common';
import type { Prisma, SupportAccessGrant as GrantRow } from '@prisma/client';
import type { SupportAccessGrant } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { PrismaService } from '../prisma/prisma.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { RbacService } from '../rbac/rbac.service';
import { isUuid, type GrantInput } from './support-access.input';
import { readRequestPage } from './support-request-audit';

/** D4: shop configuration grants and withdraws consent. */
export const MANAGE_PERMISSION = 'iam:shop_config';

/** The session actor with its shop resolved; sessions without a shop never get here. */
export type ShopActor = ActorContext & { merchantId: string; userId: string };

const HOUR_MS = 60 * 60 * 1000;

/** D3: the status is derived at read time, so an expired grant needs no job to end it. */
export function toGrant(row: GrantRow, now: Date): SupportAccessGrant {
  const status = row.revoked_at ? 'REVOKED' : row.expires_at <= now ? 'EXPIRED' : 'ACTIVE';
  return {
    id: row.id,
    purpose: row.purpose as SupportAccessGrant['purpose'],
    scope: row.scope === 'READ_WRITE' ? 'READ_WRITE' : 'READ_ONLY',
    status,
    granted_by: row.granted_by,
    granted_at: row.granted_at.toISOString(),
    expires_at: row.expires_at.toISOString(),
    revoked_by: row.revoked_by,
    revoked_at: row.revoked_at?.toISOString() ?? null,
  };
}

const forbidden = () =>
  new CanonicalApiException(403, 'FORBIDDEN', 'Bạn không có quyền thực hiện thao tác này');

/** FEAT-SEC-02 A1: a shop's time-bound, revocable consent for Ship Dễ support access. */
@Injectable()
export class SupportAccessService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(RbacService) private readonly rbac: RbacService
  ) {}

  /**
   * D5: each write locks the shop row first, then re-authorizes the actor under row locks. Read
   * Committed is relied on: after waiting for the shop lock, the active-grant read sees the grant
   * or revocation the previous holder committed, so at most one grant is active per shop.
   */
  private write<T>(
    actor: ShopActor,
    work: (tx: Prisma.TransactionClient, now: Date) => Promise<T>
  ) {
    return this.db.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT id FROM merchants WHERE id = ${actor.merchantId}::uuid FOR NO KEY UPDATE`;
        const { permSet } = await this.rbac.lockAndAuthorizeActor(tx, actor, []);
        if (!permSet.has(MANAGE_PERMISSION)) throw forbidden();
        return work(tx, new Date());
      },
      { isolationLevel: 'ReadCommitted' }
    );
  }

  private active(tx: Prisma.TransactionClient, merchantId: string, now: Date) {
    return tx.supportAccessGrant.findFirst({
      where: { merchant_id: merchantId, revoked_at: null, expires_at: { gt: now } },
      orderBy: { granted_at: 'desc' },
    });
  }

  /** D6: structured fields only; the correlation id is kept only when it is a UUID. */
  private audit(
    tx: Prisma.TransactionClient,
    actor: ShopActor,
    action: string,
    row: GrantRow,
    correlationId: string
  ) {
    const correlation = isUuid(correlationId) ? correlationId : null;
    return tx.auditLog.create({
      data: {
        merchant_id: actor.merchantId,
        user_id: actor.userId,
        actor: actor.userId,
        action,
        entity_type: 'support_access_grant',
        entity_id: row.id,
        new_value: {
          purpose: row.purpose,
          scope: row.scope,
          granted_at: row.granted_at.toISOString(),
          expires_at: row.expires_at.toISOString(),
          revoked_at: row.revoked_at?.toISOString() ?? null,
          correlation_id: correlation,
        },
        reason: correlation ? `correlation_id:${correlation}` : null,
      },
    });
  }

  async create(actor: ShopActor, input: GrantInput, correlationId: string) {
    return this.write(actor, async (tx, now) => {
      if (await this.active(tx, actor.merchantId, now)) {
        throw new CanonicalApiException(
          409,
          'CONFLICT',
          'Cửa hàng đang có một quyền truy cập hỗ trợ còn hiệu lực; hãy thu hồi trước khi cấp mới'
        );
      }
      const row = await tx.supportAccessGrant.create({
        data: {
          merchant_id: actor.merchantId,
          purpose: input.purpose,
          scope: input.scope,
          granted_by: actor.userId,
          granted_at: now,
          expires_at: new Date(now.getTime() + input.duration_hours * HOUR_MS),
        },
      });
      await this.audit(tx, actor, 'support_access.granted', row, correlationId);
      return toGrant(row, now);
    });
  }

  /** D2: withdraws whichever grant is active now; with none active the answer is 409. */
  async revokeActive(actor: ShopActor, correlationId: string) {
    return this.write(actor, async (tx, now) => {
      const current = await this.active(tx, actor.merchantId, now);
      if (!current) {
        throw new CanonicalApiException(
          409,
          'CONFLICT',
          'Không có quyền truy cập hỗ trợ nào đang hiệu lực'
        );
      }
      const row = await tx.supportAccessGrant.update({
        where: { id: current.id, merchant_id: actor.merchantId, revoked_at: null },
        // Another instance's clock may trail the grant's; never revoke before it was granted.
        data: {
          revoked_at: now < current.granted_at ? current.granted_at : now,
          revoked_by: actor.userId,
        },
      });
      await this.audit(tx, actor, 'support_access.revoked', row, correlationId);
      return toGrant(row, now);
    });
  }

  /** D11: the shop owner's page of requests Ship Dễ support made under the shop's grants. */
  async listRequests(actor: ShopActor, page: number) {
    return this.db.$transaction(
      async (tx) => {
        const { permSet } = await this.rbac.lockAndAuthorizeActor(tx, actor, []);
        if (!permSet.has(MANAGE_PERMISSION)) throw forbidden();
        return readRequestPage(tx, actor.merchantId, page);
      },
      { isolationLevel: 'ReadCommitted' }
    );
  }
}

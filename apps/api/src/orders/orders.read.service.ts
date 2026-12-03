import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { CanonicalApiException } from '../auth/auth.service';
import { PrismaService } from '../prisma/prisma.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { RbacService } from '../rbac/rbac.service';
import { isUuid } from './order-input';
import { ORDER_VIEW, inScopeSnapshot, orderInScope, orderOrigin, orderScopes } from './order-scope';
import { PII_UNMASK, orderView } from './order-view';
import { auditCorrelationId } from '../audit/audit-correlation';

@Injectable()
export class OrdersReadService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(RbacService) private readonly rbac: RbacService
  ) {}

  /**
   * Reads one order. Permission, scopes and the PII decision all come from one locked authorization
   * snapshot, so a revocation after the guard ran is honoured. `permission` is ORDER_VIEW for GET and
   * ORDER_CREATE when a create (or its replay) returns the order it just wrote.
   */
  async detail(actor: ActorContext, id: string, correlationId: string, permission = ORDER_VIEW) {
    const merchant_id = actor.merchantId;
    const view = await inScopeSnapshot(this.db, async (tx: Prisma.TransactionClient) => {
      const { actorSnapshot, permSet } = await this.rbac.lockAndAuthorizeActor(tx, actor, []);
      if (actorSnapshot.role === 'PLATFORM_ADMIN' || !permSet.has(permission))
        throw new CanonicalApiException(403, 'FORBIDDEN', 'Bạn không có quyền xem đơn hàng');
      const order =
        isUuid(id) &&
        (await tx.order.findFirst({
          where: { id: id.toLowerCase(), merchant_id },
          include: { items: { where: { merchant_id }, orderBy: { line_no: 'asc' } } },
        }));
      if (!order) return null;
      const scopes = await orderScopes(tx, actorSnapshot, permSet);
      if (!orderInScope(scopes, await orderOrigin(tx, merchant_id, order))) return null;
      return orderView(order, permSet.has(PII_UNMASK));
    });
    if (view) return { data: view, meta: { correlation_id: correlationId } };
    // Foreign, missing and out-of-scope orders are refused alike; the denial names no foreign row.
    await this.db.auditLog.create({
      data: {
        merchant_id,
        user_id: actor.userId,
        actor: actor.userId,
        action: 'ORDER_READ_DENIED',
        entity_type: 'Order',
        entity_id: isUuid(id) ? id.toLowerCase() : 'invalid-id',
        new_value: { correlation_id: auditCorrelationId(correlationId) },
      },
    });
    throw new CanonicalApiException(
      HttpStatus.NOT_FOUND,
      'RESOURCE_NOT_FOUND',
      'Không tìm thấy đơn hàng'
    );
  }
}

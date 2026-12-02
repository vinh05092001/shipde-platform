import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { CanonicalApiException } from '../auth/auth.service';
import { PrismaService } from '../prisma/prisma.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { RbacService } from '../rbac/rbac.service';
import { isUuid } from './order-input';
import { orderInScope, orderScopes } from './order-scope';
import { PII_UNMASK, orderView } from './order-view';

@Injectable()
export class OrdersReadService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(RbacService) private readonly rbac: RbacService
  ) {}

  async detail(actor: ActorContext, id: string, correlationId: string) {
    const merchant_id = actor.merchantId;
    const order =
      isUuid(id) &&
      (await this.db.extended.order.findFirst({
        where: { id: id.toLowerCase(), merchant_id },
        include: { items: { where: { merchant_id }, orderBy: { line_no: 'asc' } } },
      }));
    const permissions = new Set(await this.rbac.getActorPermissions(actor));
    if (order && orderInScope(await orderScopes(this.db, actor, permissions), order)) {
      return {
        data: orderView(order, permissions.has(PII_UNMASK)),
        meta: { correlation_id: correlationId },
      };
    }
    // Foreign, missing and out-of-scope orders are refused alike; the denial names no foreign row.
    await this.db.auditLog.create({
      data: {
        merchant_id,
        user_id: actor.userId,
        actor: actor.userId,
        action: 'ORDER_READ_DENIED',
        entity_type: 'Order',
        entity_id: isUuid(id) ? id.toLowerCase() : 'invalid-id',
        new_value: { correlation_id: correlationId },
      },
    });
    throw new CanonicalApiException(
      HttpStatus.NOT_FOUND,
      'RESOURCE_NOT_FOUND',
      'Không tìm thấy đơn hàng'
    );
  }
}

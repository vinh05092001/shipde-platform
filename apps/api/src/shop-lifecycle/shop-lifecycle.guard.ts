import {
  type CanActivate,
  type ExecutionContext,
  Inject,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { newWorkRefusal } from './shop-lifecycle.policy';

type ShopRequest = { merchantId?: unknown; shopLifecycleState?: unknown };

/**
 * FEAT-ADM-05 D1 "new work" guard. Place it after SessionGuard (and PermissionsGuard) on the
 * create/update/cancel, bulk, import, quote, pickup and carrier-connect routes listed in
 * FEAT-ADM-05.md. A RESTRICTED or SUSPENDED shop gets 403 SHOP_RESTRICTED, a CLOSED one 403
 * SHOP_CLOSED; reads, tracking, webhooks, statements, reconciliation, claims, returns and export
 * never pass through it.
 */
@Injectable()
export class ShopLifecycleGuard implements CanActivate {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<ShopRequest>();
    const merchantId = req.merchantId;
    // A session without a shop is refused by the route's own shop check.
    if (typeof merchantId !== 'string' || merchantId.length === 0) return true;
    // SessionGuard reads the state with the session; a fresh read covers anything else.
    let state = req.shopLifecycleState;
    if (typeof state !== 'string') {
      try {
        const shop = await this.prisma.merchant.findUnique({
          where: { id: merchantId },
          select: { lifecycle_state: true },
        });
        state = shop?.lifecycle_state;
      } catch {
        throw new ServiceUnavailableException({
          error: {
            code: 'SERVICE_UNAVAILABLE',
            message: 'Chưa kiểm tra được trạng thái cửa hàng. Thử lại sau.',
            retryable: true,
          },
        });
      }
    }
    const refusal = newWorkRefusal(state);
    if (refusal) throw refusal;
    return true;
  }
}

import {
  Body,
  Controller,
  Get,
  Headers,
  Inject,
  Param,
  Post,
  Req,
  UseFilters,
  UseGuards,
} from '@nestjs/common';
import { normalizeCorrelationId } from '@shipde/config';
import { CanonicalApiException } from '../auth/auth.service';
import { PermissionsGuard, RbacSeedGuard, RequirePermissions } from '../rbac/rbac.guard';
import type { ActorContext } from '../rbac/rbac.dto';
import { RbacService } from '../rbac/rbac.service';
import { SessionGuard } from '../session/session.guard';
import { SupportExceptionFilter } from '../support/support-exception.filter';
import { ORDER_PERMISSION } from './order-scope';
import { OrdersCreateService } from './orders.create.service';
import { OrdersReadService } from './orders.read.service';

type ShopRequest = {
  userId?: string;
  merchantId?: string;
  sessionId?: string;
  correlationId?: string;
  actorContext?: ActorContext;
};

/** FEAT-SRC-01 manual source orders. Every route needs a shop session and order:view_create. */
@Controller('api/v1/orders')
@UseGuards(RbacSeedGuard, SessionGuard, PermissionsGuard)
@UseFilters(SupportExceptionFilter)
@RequirePermissions(ORDER_PERMISSION)
export class OrdersController {
  constructor(
    @Inject(RbacService) private readonly rbac: RbacService,
    @Inject(OrdersCreateService) private readonly creation: OrdersCreateService,
    @Inject(OrdersReadService) private readonly reads: OrdersReadService
  ) {}

  private async shopActor(req: ShopRequest): Promise<ActorContext> {
    const actor = req.actorContext ?? (await this.rbac.resolveActorFromSession(req));
    if (!req.merchantId || actor.merchantId !== req.merchantId || actor.role === 'PLATFORM_ADMIN')
      throw new CanonicalApiException(403, 'FORBIDDEN', 'Cần phiên làm việc của cửa hàng');
    return actor;
  }

  @Post()
  async create(
    @Req() req: ShopRequest,
    @Body() body: unknown,
    @Headers('idempotency-key') key: unknown
  ) {
    const actor = await this.shopActor(req);
    return this.creation.create(actor, body, key, normalizeCorrelationId(req.correlationId));
  }

  @Get(':id')
  async detail(@Req() req: ShopRequest, @Param('id') id: string) {
    const actor = await this.shopActor(req);
    return this.reads.detail(actor, id, normalizeCorrelationId(req.correlationId));
  }
}

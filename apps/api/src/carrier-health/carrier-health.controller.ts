import { Controller, Get, Inject, Query, Req, UseFilters, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { normalizeCorrelationId } from '@shipde/config';
import type { CarrierHealthListResponse } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { pageInput } from '../carrier-accounts/carrier-account-input';
import { CONNECT_PERMISSION } from '../carrier-accounts/carrier-account-scope';
import { PermissionsGuard, RbacSeedGuard, RequirePermissions } from '../rbac/rbac.guard';
import { RbacService } from '../rbac/rbac.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { SessionGuard } from '../session/session.guard';
import { CarrierHealthExceptionFilter } from './carrier-health-exception.filter';
import { CarrierHealthService } from './carrier-health.service';
import { HEALTH_POLICY } from './health-policy';

type ShopRequest = Request & {
  correlationId?: string;
  actorContext?: ActorContext;
  userId?: string;
  merchantId?: string;
  sessionId?: string;
};

/** FEAT-CAR-07 A1: listCarrierHealth. */
@Controller('api/v1/carrier-health')
@UseGuards(RbacSeedGuard, SessionGuard)
@UseFilters(CarrierHealthExceptionFilter)
export class CarrierHealthController {
  constructor(
    @Inject(CarrierHealthService) private readonly health: CarrierHealthService,
    @Inject(RbacService) private readonly rbac: RbacService
  ) {}

  // The guard checks the list permission; the service re-reads grants and filters accounts.
  @Get()
  @UseGuards(PermissionsGuard)
  @RequirePermissions(CONNECT_PERMISSION)
  async list(
    @Req() req: ShopRequest,
    @Query('page') page: unknown,
    @Query('page_size') pageSize: unknown
  ): Promise<CarrierHealthListResponse> {
    const correlation_id = req.correlationId || normalizeCorrelationId();
    const paging = pageInput(page, pageSize);
    const actor = req.actorContext ?? (await this.rbac.resolveActorFromSession(req));
    if (!actor?.merchantId) {
      throw new CanonicalApiException(403, 'FORBIDDEN', 'Cần phiên làm việc của cửa hàng');
    }
    const { items, evaluated_at } = await this.health.list(actor, paging);
    const window_minutes = HEALTH_POLICY.windowMinutes;
    return { data: items, meta: { correlation_id, ...paging, window_minutes, evaluated_at } };
  }
}

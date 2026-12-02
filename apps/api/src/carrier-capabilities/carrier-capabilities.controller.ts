import { Controller, Get, Inject, Query, Req, UseFilters, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { normalizeCorrelationId } from '@shipde/config';
import type { CarrierCapabilityListResponse } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { pageInput } from '../carrier-accounts/carrier-account-input';
import { CONNECT_PERMISSION } from '../carrier-accounts/carrier-account-scope';
import { PermissionsGuard, RbacSeedGuard, RequirePermissions } from '../rbac/rbac.guard';
import { RbacService } from '../rbac/rbac.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { SessionGuard } from '../session/session.guard';
import { CarrierCapabilitiesExceptionFilter } from './carrier-capabilities-exception.filter';
import { CarrierCapabilitiesService } from './carrier-capabilities.service';

type ShopRequest = Request & {
  correlationId?: string;
  actorContext?: ActorContext;
  userId?: string;
  merchantId?: string;
  sessionId?: string;
};

/** FEAT-CAR-06 A1: listCarrierCapabilities. */
@Controller('api/v1/carrier-capabilities')
@UseGuards(RbacSeedGuard, SessionGuard)
@UseFilters(CarrierCapabilitiesExceptionFilter)
export class CarrierCapabilitiesController {
  constructor(
    @Inject(CarrierCapabilitiesService) private readonly capabilities: CarrierCapabilitiesService,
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
  ): Promise<CarrierCapabilityListResponse> {
    const correlation_id = req.correlationId || normalizeCorrelationId();
    const paging = pageInput(page, pageSize);
    const actor = req.actorContext ?? (await this.rbac.resolveActorFromSession(req));
    if (!actor?.merchantId) {
      throw new CanonicalApiException(403, 'FORBIDDEN', 'Cần phiên làm việc của cửa hàng');
    }
    const data = await this.capabilities.list(actor, paging);
    return { data, meta: { correlation_id, ...paging } };
  }
}

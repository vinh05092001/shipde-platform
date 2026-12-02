import { Controller, Get, Inject, Query, Req, UseFilters, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { normalizeCorrelationId } from '@shipde/config';
import { CanonicalApiException } from '../auth/auth.service';
import { pageInput } from '../carrier-accounts/carrier-account-input';
import { CONNECT_PERMISSION } from '../carrier-accounts/carrier-account-scope';
import { PermissionsGuard, RbacSeedGuard, RequirePermissions } from '../rbac/rbac.guard';
import { RbacService } from '../rbac/rbac.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { SessionGuard } from '../session/session.guard';
import { CarrierIsolationErrorFilter } from './carrier-isolation-error.filter';
import { CircuitReadService } from './circuit-read.service';

type IsolationRequest = Request & {
  correlationId?: string;
  actorContext?: ActorContext;
  userId?: string;
  merchantId?: string;
  sessionId?: string;
};

/** FEAT-CAR-08 A1: read-only circuit state of the carrier accounts in the caller's scope. */
@Controller('api/v1/carrier-isolation')
@UseGuards(RbacSeedGuard, SessionGuard)
@UseFilters(CarrierIsolationErrorFilter)
export class CarrierIsolationController {
  constructor(
    @Inject(CircuitReadService) private readonly circuits: CircuitReadService,
    @Inject(RbacService) private readonly rbac: RbacService
  ) {}

  @Get('circuits')
  @UseGuards(PermissionsGuard)
  @RequirePermissions(CONNECT_PERMISSION)
  async list(
    @Req() req: IsolationRequest,
    @Query('page') page: unknown,
    @Query('page_size') pageSize: unknown
  ) {
    const correlation_id = req.correlationId || normalizeCorrelationId();
    const paging = pageInput(page, pageSize);
    const actor = req.actorContext ?? (await this.rbac.resolveActorFromSession(req));
    if (!actor?.merchantId) {
      throw new CanonicalApiException(403, 'FORBIDDEN', 'Cần phiên làm việc của cửa hàng');
    }
    const data = await this.circuits.list(actor, paging);
    return { data, meta: { correlation_id, ...paging } };
  }
}

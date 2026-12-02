import {
  Controller,
  Get,
  HttpStatus,
  Inject,
  Query,
  Req,
  Res,
  UseFilters,
  UseGuards,
} from '@nestjs/common';
import type { Request, Response } from 'express';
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
    @Res() res: Response,
    @Query('page') page: unknown,
    @Query('page_size') pageSize: unknown
  ): Promise<void> {
    const correlation_id = req.correlationId || normalizeCorrelationId();
    const paging = pageInput(page, pageSize);
    const actor = req.actorContext ?? (await this.rbac.resolveActorFromSession(req));
    if (!actor?.merchantId) {
      throw new CanonicalApiException(403, 'FORBIDDEN', 'Cần phiên làm việc của cửa hàng');
    }
    const data = await this.circuits.list(actor, paging);
    // D8: live state is never cacheable. end() bypasses Express send(), so no ETag is generated
    // and a conditional request (If-None-Match: *) cannot turn this into a 304.
    res
      .status(HttpStatus.OK)
      .set('Cache-Control', 'private, no-store')
      .type('application/json')
      .end(JSON.stringify({ data, meta: { correlation_id, ...paging } }));
  }
}

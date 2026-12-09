import {
  Body,
  Controller,
  Get,
  Inject,
  Post,
  Query,
  Req,
  Res,
  UseFilters,
  UseGuards,
} from '@nestjs/common';
import type { Response } from 'express';
import { normalizeCorrelationId } from '@shipde/config';
import { CanonicalApiException } from '../auth/auth.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { PermissionsGuard, RbacSeedGuard, RequirePermissions } from '../rbac/rbac.guard';
import { SessionGuard } from '../session/session.guard';
import { SupportAccessExceptionFilter } from './support-access.filter';
import { grantInput } from './support-access.input';
import { MANAGE_PERMISSION, SupportAccessService, type ShopActor } from './support-access.service';
import { requestPageQuery } from './support-request-audit';

type ShopRequest = {
  merchantId?: string | null;
  correlationId?: string;
  actorContext?: ActorContext;
};

/** Not cacheable; res.end bypasses Express send(), so no ETag and never a 304 (D7). */
function send(res: Response, status: number, body: unknown) {
  res
    .status(status)
    .set('Cache-Control', 'private, no-store')
    .type('application/json')
    .end(JSON.stringify(body));
}

/** FEAT-SEC-02 A1: grantSupportAccess and revokeSupportAccess; C1: listSupportAccessRequests. */
@Controller('api/v1/support/access-grants')
@UseGuards(RbacSeedGuard, SessionGuard, PermissionsGuard)
@UseFilters(SupportAccessExceptionFilter)
export class SupportAccessController {
  constructor(@Inject(SupportAccessService) private readonly grants: SupportAccessService) {}

  /** The shop comes only from the session; a session without one is 403 before any input check. */
  private actor(req: ShopRequest): ShopActor {
    const actor = req.actorContext;
    if (!req.merchantId || !actor?.userId) {
      throw new CanonicalApiException(403, 'FORBIDDEN', 'Cần phiên làm việc của cửa hàng');
    }
    return { ...actor, merchantId: req.merchantId, userId: actor.userId };
  }

  @Post()
  @RequirePermissions(MANAGE_PERMISSION)
  async create(
    @Req() req: ShopRequest,
    @Res() res: Response,
    @Body() body: unknown
  ): Promise<void> {
    const actor = this.actor(req);
    const correlation_id = normalizeCorrelationId(req.correlationId);
    const data = await this.grants.create(actor, grantInput(body), correlation_id);
    send(res, 201, { data, meta: { correlation_id } });
  }

  @Post('revoke-active')
  @RequirePermissions(MANAGE_PERMISSION)
  async revoke(@Req() req: ShopRequest, @Res() res: Response): Promise<void> {
    const actor = this.actor(req);
    const correlation_id = normalizeCorrelationId(req.correlationId);
    const data = await this.grants.revokeActive(actor, correlation_id);
    send(res, 200, { data, meta: { correlation_id } });
  }

  /** C1 (D11): the requests Ship Dễ support made under this shop's grants, newest first. */
  @Get('requests')
  @RequirePermissions(MANAGE_PERMISSION)
  async requests(
    @Req() req: ShopRequest,
    @Res() res: Response,
    @Query() query: Record<string, unknown>
  ): Promise<void> {
    const actor = this.actor(req);
    const correlation_id = normalizeCorrelationId(req.correlationId);
    const data = await this.grants.listRequests(actor, requestPageQuery(query ?? {}));
    send(res, 200, { data, meta: { correlation_id } });
  }
}

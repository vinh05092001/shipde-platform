import {
  Controller,
  Get,
  Headers,
  HttpCode,
  Inject,
  Param,
  Post,
  Req,
  Res,
  UseFilters,
  UseGuards,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { normalizeCorrelationId } from '@shipde/config';
import { CanonicalApiException } from '../auth/auth.service';
import { PermissionsGuard, RbacSeedGuard, RequirePermissions } from '../rbac/rbac.guard';
import { RbacService } from '../rbac/rbac.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { SessionGuard } from '../session/session.guard';
import { CONNECT_PERMISSION } from './carrier-account-scope';
import { CarrierAccountsExceptionFilter } from './carrier-accounts-exception.filter';
import { ConnectionTestService } from './connection-test.service';

type ShopRequest = Request & {
  correlationId?: string;
  actorContext?: ActorContext;
  userId?: string;
  merchantId?: string;
  sessionId?: string;
};

/** FEAT-CAR-04 A1: testCarrierAccount. Separate class so CAR-02/03 routes stay untouched. */
@Controller('api/v1/carrier-accounts')
@UseGuards(RbacSeedGuard, SessionGuard)
@UseFilters(CarrierAccountsExceptionFilter)
export class ConnectionTestController {
  constructor(
    @Inject(ConnectionTestService) private readonly tests: ConnectionTestService,
    @Inject(RbacService) private readonly rbac: RbacService
  ) {}

  @Get(':id/connect-result/:commandId')
  @UseGuards(PermissionsGuard)
  @RequirePermissions(CONNECT_PERMISSION)
  async connectResult(
    @Param('id') id: string,
    @Param('commandId') commandId: string,
    @Req() req: ShopRequest,
    @Res() res: Response
  ) {
    const actor = req.actorContext ?? (await this.rbac.resolveActorFromSession(req));
    if (!actor?.merchantId)
      throw new CanonicalApiException(403, 'FORBIDDEN', 'Cần phiên làm việc của cửa hàng');
    const data = await this.tests.connectResult(actor, id, commandId);
    res
      .status(200)
      .setHeader('Content-Type', 'application/json; charset=utf-8')
      .setHeader('Cache-Control', 'private, no-store')
      .end(
        JSON.stringify({
          data,
          meta: { correlation_id: req.correlationId || normalizeCorrelationId() },
        })
      );
  }

  // D2: the connect audience may test; the service re-reads grants under the actor lock.
  @Post(':id/test')
  @HttpCode(202)
  @UseGuards(PermissionsGuard)
  @RequirePermissions(CONNECT_PERMISSION)
  async test(
    @Param('id') id: string,
    @Headers('idempotency-key') key: string | undefined,
    @Req() req: ShopRequest
  ) {
    const correlation_id = req.correlationId || normalizeCorrelationId();
    const actor = req.actorContext ?? (await this.rbac.resolveActorFromSession(req));
    if (!actor?.merchantId) {
      throw new CanonicalApiException(403, 'FORBIDDEN', 'Cần phiên làm việc của cửa hàng');
    }
    const data = await this.tests.test(actor, id, key, correlation_id);
    return { data, meta: { correlation_id } };
  }
}

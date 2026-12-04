import {
  Body,
  Controller,
  Headers,
  HttpCode,
  Inject,
  Param,
  Post,
  Req,
  UseFilters,
  UseGuards,
} from '@nestjs/common';
import type { Request } from 'express';
import { normalizeCorrelationId } from '@shipde/config';
import { CanonicalApiException } from '../auth/auth.service';
import { CONNECT_PERMISSION } from '../carrier-accounts/carrier-account-scope';
import { PermissionsGuard, RbacSeedGuard, RequirePermissions } from '../rbac/rbac.guard';
import type { ActorContext } from '../rbac/rbac.dto';
import { RbacService } from '../rbac/rbac.service';
import { SessionGuard } from '../session/session.guard';
import { CredentialErrorFilter } from './credential-error.filter';
import { CredentialLifecycleService } from './credential-lifecycle.service';

type ShopRequest = Request & {
  correlationId?: string;
  actorContext?: ActorContext;
  userId?: string;
  merchantId?: string;
  sessionId?: string;
};

/** FEAT-CAR-05 A1: rotateCarrierCredential and revokeCarrierCredential. */
@Controller('api/v1/carrier-accounts/:id/credential')
@UseGuards(RbacSeedGuard, SessionGuard, PermissionsGuard)
@RequirePermissions(CONNECT_PERMISSION)
@UseFilters(CredentialErrorFilter)
export class CredentialLifecycleController {
  constructor(
    @Inject(CredentialLifecycleService) private readonly credentials: CredentialLifecycleService,
    @Inject(RbacService) private readonly rbac: RbacService
  ) {}

  private async actor(req: ShopRequest): Promise<ActorContext> {
    const actor = req.actorContext ?? (await this.rbac.resolveActorFromSession(req));
    if (!actor?.merchantId) {
      throw new CanonicalApiException(403, 'FORBIDDEN', 'Cần phiên làm việc của cửa hàng');
    }
    return actor;
  }

  @Post('rotate')
  @HttpCode(200)
  async rotate(
    @Param('id') id: string,
    @Body() body: unknown,
    @Headers('idempotency-key') key: string | undefined,
    @Req() req: ShopRequest
  ) {
    const correlation_id = req.correlationId || normalizeCorrelationId();
    const actor = await this.actor(req);
    const data = await this.credentials.rotate(actor, id, body, key, correlation_id);
    return { data, meta: { correlation_id } };
  }

  @Post('revoke')
  @HttpCode(200)
  async revoke(@Param('id') id: string, @Req() req: ShopRequest) {
    const correlation_id = req.correlationId || normalizeCorrelationId();
    const data = await this.credentials.revoke(await this.actor(req), id, correlation_id);
    return { data, meta: { correlation_id } };
  }
}

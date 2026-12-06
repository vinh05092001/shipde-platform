import {
  Body,
  Controller,
  Headers,
  Inject,
  Param,
  Post,
  Req,
  Res,
  UseFilters,
  UseGuards,
} from '@nestjs/common';
import type { Response } from 'express';
import { normalizeCorrelationId } from '@shipde/config';
import { CanonicalApiException } from '../auth/auth.service';
import { CONNECT_PERMISSION } from '../carrier-accounts/carrier-account-scope';
import { CarrierAccountsExceptionFilter } from '../carrier-accounts/carrier-accounts-exception.filter';
import type { ActorContext } from '../rbac/rbac.dto';
import { PermissionsGuard, RbacSeedGuard, RequirePermissions } from '../rbac/rbac.guard';
import { RbacService } from '../rbac/rbac.service';
import { SessionGuard } from '../session/session.guard';
import { CarrierWebhookSecretService } from './carrier-webhook-secret.service';
import type { WebhookSecretRequest } from './webhook-secret-body-parser';

type ShopRequest = WebhookSecretRequest & {
  correlationId?: string;
  actorContext?: ActorContext;
  userId?: string;
  merchantId?: string;
  sessionId?: string;
};

/**
 * FEAT-TRK-01 Slice A2b (AC-TRK-01-07): merchant-scoped owner reveal and rotation of carrier
 * webhook signing secrets. Enforces live owner capability and fresh MFA on both operations and
 * responds with `Cache-Control: private, no-store` and no ETag.
 */
@Controller('api/v1/carrier-accounts/:id/webhook-secret')
@UseGuards(RbacSeedGuard, SessionGuard, PermissionsGuard)
@RequirePermissions(CONNECT_PERMISSION)
@UseFilters(CarrierAccountsExceptionFilter)
export class CarrierWebhookSecretController {
  constructor(
    @Inject(CarrierWebhookSecretService) private readonly secrets: CarrierWebhookSecretService,
    @Inject(RbacService) private readonly rbac: RbacService
  ) {}

  private async actor(req: ShopRequest): Promise<ActorContext> {
    const actor = req.actorContext ?? (await this.rbac.resolveActorFromSession(req));
    if (!actor?.merchantId) {
      throw new CanonicalApiException(403, 'FORBIDDEN', 'Cần phiên làm việc của cửa hàng');
    }
    return actor;
  }

  private sendSecret(res: Response, data: unknown, correlation_id: string) {
    // Written directly so Express adds no ETag and intermediaries never cache secret material.
    res
      .status(200)
      .setHeader('Content-Type', 'application/json; charset=utf-8')
      .setHeader('Cache-Control', 'private, no-store')
      .setHeader('Pragma', 'no-cache')
      .end(JSON.stringify({ data, meta: { correlation_id } }));
  }

  @Post('reveal')
  async reveal(@Param('id') id: string, @Req() req: ShopRequest, @Res() res: Response) {
    const correlation_id = req.correlationId || normalizeCorrelationId();
    const data = await this.secrets.reveal(
      await this.actor(req),
      id,
      correlation_id,
      req.webhookSecretBodyError
    );
    this.sendSecret(res, data, correlation_id);
  }

  @Post('rotate')
  async rotate(
    @Param('id') id: string,
    @Body() body: unknown,
    @Headers('idempotency-key') key: string | undefined,
    @Req() req: ShopRequest,
    @Res() res: Response
  ) {
    const correlation_id = req.correlationId || normalizeCorrelationId();
    const data = await this.secrets.rotate(
      await this.actor(req),
      id,
      body,
      key,
      correlation_id,
      req.webhookSecretBodyError
    );
    this.sendSecret(res, data, correlation_id);
  }
}

import {
  Body,
  Controller,
  Get,
  Inject,
  Post,
  Req,
  Res,
  UseGuards,
  UseFilters,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { normalizeCorrelationId } from '@shipde/config';
import { PermissionsGuard, RbacSeedGuard, RequirePermissions } from '../rbac/rbac.guard';
import type { ActorContext } from '../rbac/rbac.dto';
import { SessionGuard } from '../session/session.guard';
import { ShopLifecycleGuard } from '../shop-lifecycle/shop-lifecycle.guard';
import { CONNECT_PERMISSION } from './carrier-account-scope';
import { CarrierAccountsExceptionFilter } from './carrier-accounts-exception.filter';
import { GhnLinkService } from './ghn-link.service';

type AuthorizedRequest = Request & { actorContext: ActorContext; correlationId?: string };
function reply(res: Response, data: unknown, correlation_id: string) {
  res
    .status(200)
    .setHeader('Cache-Control', 'private, no-store')
    .type('application/json')
    .end(JSON.stringify({ data, meta: { correlation_id } }));
}

@Controller('api/v1/carrier-accounts/ghn-link')
@UseGuards(RbacSeedGuard, SessionGuard, PermissionsGuard)
@RequirePermissions(CONNECT_PERMISSION)
@UseFilters(CarrierAccountsExceptionFilter)
export class GhnLinkController {
  constructor(@Inject(GhnLinkService) private readonly links: GhnLinkService) {}
  @Get('availability')
  available(@Req() req: AuthorizedRequest, @Res() res: Response) {
    const environments = ['sandbox', 'production'].filter((e) => this.links.available(e));
    reply(res, { environments }, req.correlationId ?? normalizeCorrelationId());
  }
  @Post('otp')
  @UseGuards(ShopLifecycleGuard)
  async send(@Req() req: AuthorizedRequest, @Body() body: unknown, @Res() res: Response) {
    reply(
      res,
      await this.links.start(req.actorContext, body),
      req.correlationId ?? normalizeCorrelationId()
    );
  }
  @Post('verify')
  @UseGuards(ShopLifecycleGuard)
  async verify(@Req() req: AuthorizedRequest, @Body() body: unknown, @Res() res: Response) {
    const id = req.correlationId ?? normalizeCorrelationId();
    reply(res, await this.links.verify(req.actorContext, body, id), id);
  }
}

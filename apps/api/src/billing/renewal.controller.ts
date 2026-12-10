import { ThrottleBucket } from '../throttle/throttle.policy';
import {
  Controller,
  Get,
  Headers,
  Inject,
  Param,
  Post,
  Query,
  Req,
  Res,
  UseFilters,
  UseGuards,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { normalizeCorrelationId } from '@shipde/config';
import { sendJson } from '../admin-jobs/admin-jobs-exception.filter';
import type { Operator } from '../auth/shop-entitlements.service';
import { AdminAuthGuard } from '../auth/admin-auth.guard';
import { CanonicalApiException } from '../auth/auth.service';
import { OrderErrorFilter } from '../orders/order-error.filter';
import { PermissionsGuard, RbacSeedGuard, RequirePermissions } from '../rbac/rbac.guard';
import { SessionGuard } from '../session/session.guard';
import { BILLING_PERMISSION, type BillingActor } from './billing.service';
import { authorizeSePay } from './renewal-rules';
import { RenewalService } from './renewal.service';
import { renewalQr } from './renewal-qr';
import { readAdjustmentBody } from './usage-adjustment-body';
import { SepayService } from './sepay.service';

const readBody = async (req: Request) => (await readAdjustmentBody(req)) as Record<string, unknown>;

type ShopRequest = Request & {
  actorContext?: BillingActor;
  merchantId?: string;
  correlationId?: string;
};
function shop(req: ShopRequest) {
  const actor = req.actorContext;
  if (!actor?.merchantId || actor.merchantId !== req.merchantId || !actor.userId)
    throw new CanonicalApiException(403, 'FORBIDDEN', 'Cần phiên làm việc của cửa hàng');
  return actor;
}
function reply(req: ShopRequest, res: Response, data: unknown, status = 200) {
  sendJson(res, status, {
    data,
    meta: { correlation_id: req.correlationId ?? normalizeCorrelationId() },
  });
}

@Controller('api/v1/billing')
@UseGuards(RbacSeedGuard, SessionGuard, PermissionsGuard)
@RequirePermissions(BILLING_PERMISSION)
@UseFilters(OrderErrorFilter)
export class RenewalController {
  constructor(@Inject(RenewalService) private readonly service: RenewalService) {}
  @Get('plans')
  async plans(@Req() req: ShopRequest, @Res() res: Response) {
    reply(req, res, await this.service.plans(shop(req)));
  }
  @Get('subscription')
  async subscription(@Req() req: ShopRequest, @Res() res: Response) {
    reply(req, res, await this.service.subscription(shop(req)));
  }
  @Post('payment-intents')
  @ThrottleBucket('finance-write')
  async create(@Req() req: ShopRequest, @Res() res: Response) {
    reply(req, res, await this.service.create(shop(req), await readBody(req)), 201);
  }
  @Get('payment-intents/:id/qr')
  async qr(@Req() req: ShopRequest, @Res() res: Response, @Param('id') id: string) {
    const intent = await this.service.intent(shop(req), id);
    reply(req, res, await renewalQr(intent.bank?.qr_url));
  }
  @Get('payment-intents/:id')
  async intent(@Req() req: ShopRequest, @Res() res: Response, @Param('id') id: string) {
    reply(req, res, await this.service.intent(shop(req), id));
  }
}

@Controller('api/v1/webhooks/sepay')
@UseFilters(OrderErrorFilter)
export class SepayController {
  constructor(@Inject(SepayService) private readonly service: SepayService) {}
  @Post()
  @ThrottleBucket('finance-write')
  async receive(
    @Headers('authorization') header: string | undefined,
    @Req() req: Request,
    @Res() res: Response
  ) {
    authorizeSePay(header);
    await this.service.receive(await readBody(req));
    sendJson(res, 200, { success: true });
  }
}

@Controller('api/v1/admin/billing')
@UseGuards(AdminAuthGuard)
@UseFilters(OrderErrorFilter)
export class BillingMatchController {
  constructor(@Inject(SepayService) private readonly service: SepayService) {}
  @Get('unmatched')
  async unmatched(@Req() req: ShopRequest, @Res() res: Response, @Query('page') page: unknown) {
    res.setHeader('Cache-Control', 'private, no-store');
    reply(req, res, await this.service.unmatched(page));
  }
  @Post('transactions/:id/refund-outside-system')
  async refund(@Req() req: ShopRequest & Operator, @Res() res: Response, @Param('id') id: string) {
    await this.service.refundOutsideSystem(id, await readBody(req), req);
    reply(req, res, { refunded: true });
  }
  @Post('transactions/:id/match')
  @ThrottleBucket('finance-write')
  async match(@Req() req: ShopRequest & Operator, @Res() res: Response, @Param('id') id: string) {
    await this.service.manual(id, await readBody(req), req);
    reply(req, res, { matched: true });
  }
}

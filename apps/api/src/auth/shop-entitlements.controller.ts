import {
  Body,
  Controller,
  Get,
  Inject,
  Param,
  Put,
  Req,
  Res,
  UseFilters,
  UseGuards,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { isUuid } from '../audit-log/audit-log-query';
import { OrderErrorFilter } from '../orders/order-error.filter';
import { AdminAuthGuard } from './admin-auth.guard';

import type { Response } from 'express';
import { ShopEntitlementsService, type Operator } from './shop-entitlements.service';
import { ShopLimitsService } from './shop-limits.service';

function send(res: Response, correlation_id: string, data: unknown) {
  res
    .set('x-correlation-id', correlation_id)
    .set('Cache-Control', 'private, no-store')
    .type('application/json')
    .end(JSON.stringify({ data, meta: { correlation_id } }));
}

const correlationOf = (actor: Operator) =>
  isUuid(actor.correlationId) ? actor.correlationId! : randomUUID();

/**
 * FEAT-ADM-04 + FEAT-ADM-06. The carrier-performance routes stay as the FEAT-ADM-04 alias with
 * their original shape; they are declared before `:capability` so Express matches them first.
 */
@Controller('api/v1/admin/shops/:merchantId')
@UseGuards(AdminAuthGuard)
@UseFilters(OrderErrorFilter)
export class ShopEntitlementsController {
  constructor(
    @Inject(ShopEntitlementsService) private readonly service: ShopEntitlementsService,
    @Inject(ShopLimitsService) private readonly limits: ShopLimitsService
  ) {}

  @Get('entitlements/carrier-performance')
  async get(@Param('merchantId') id: string, @Req() actor: Operator, @Res() res: Response) {
    const cid = correlationOf(actor);
    send(res, cid, await this.service.execute(id, actor, cid));
  }

  @Put('entitlements/carrier-performance')
  async set(
    @Param('merchantId') id: string,
    @Req() actor: Operator,
    @Res() res: Response,
    @Body() raw: unknown
  ) {
    const cid = correlationOf(actor);
    send(res, cid, await this.service.execute(id, actor, cid, { raw }));
  }

  @Get('entitlements')
  async list(@Param('merchantId') id: string, @Req() actor: Operator, @Res() res: Response) {
    send(res, correlationOf(actor), await this.service.list(id, actor));
  }

  @Put('entitlements/:capability')
  async setCapability(
    @Param('merchantId') id: string,
    @Param('capability') capability: string,
    @Req() actor: Operator,
    @Res() res: Response,
    @Body() raw: unknown
  ) {
    const cid = correlationOf(actor);
    send(res, cid, await this.service.set(id, capability, actor, cid, raw));
  }

  @Get('limits')
  async getLimits(@Param('merchantId') id: string, @Req() actor: Operator, @Res() res: Response) {
    send(res, correlationOf(actor), await this.limits.get(id, actor));
  }

  @Put('limits')
  async setLimits(
    @Param('merchantId') id: string,
    @Req() actor: Operator,
    @Res() res: Response,
    @Body() raw: unknown
  ) {
    const cid = correlationOf(actor);
    send(res, cid, await this.limits.set(id, actor, cid, raw));
  }
}

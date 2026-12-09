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
import type { ShopEntitlementResponse } from '@shipde/contracts';
import { isUuid } from '../audit-log/audit-log-query';
import { OrderErrorFilter } from '../orders/order-error.filter';
import { AdminAuthGuard } from './admin-auth.guard';

import type { Response } from 'express';
import { ShopEntitlementsService, type Operator } from './shop-entitlements.service';

@Controller('api/v1/admin/shops/:merchantId/entitlements/carrier-performance')
@UseGuards(AdminAuthGuard)
@UseFilters(OrderErrorFilter)
export class ShopEntitlementsController {
  constructor(@Inject(ShopEntitlementsService) private readonly service: ShopEntitlementsService) {}

  @Get()
  get(@Param('merchantId') id: string, @Req() actor: Operator, @Res() res: Response) {
    return this.respond(id, actor, res);
  }

  @Put()
  set(
    @Param('merchantId') id: string,
    @Req() actor: Operator,
    @Res() res: Response,
    @Body() raw: unknown
  ) {
    return this.respond(id, actor, res, { raw });
  }

  private async respond(id: string, actor: Operator, res: Response, write?: { raw: unknown }) {
    const correlation_id = isUuid(actor.correlationId) ? actor.correlationId : randomUUID();
    const data = await this.service.execute(id, actor, correlation_id, write);
    const body: ShopEntitlementResponse = { data, meta: { correlation_id } };
    res
      .set('x-correlation-id', correlation_id)
      .set('Cache-Control', 'private, no-store')
      .type('application/json')
      .end(JSON.stringify(body));
  }
}

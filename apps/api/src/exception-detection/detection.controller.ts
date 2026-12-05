import {
  Controller,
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
import type { ExceptionDetectionResponse } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { OrderErrorFilter } from '../orders/order-error.filter';
import { PermissionsGuard, RbacSeedGuard, RequirePermissions } from '../rbac/rbac.guard';
import type { ActorContext } from '../rbac/rbac.dto';
import { SessionGuard } from '../session/session.guard';
import { DETECT_PERMISSION, DetectionService } from './detection.service';

type ShopRequest = Request & {
  merchantId?: string;
  correlationId?: string;
  actorContext?: ActorContext;
};

/** FEAT-EXC-01 A1: detectShipmentExceptions. The canonical /orders envelope filter is reused (D7). */
@Controller('api/v1/shipments')
@UseGuards(RbacSeedGuard, SessionGuard, PermissionsGuard)
@UseFilters(OrderErrorFilter)
export class DetectionController {
  constructor(@Inject(DetectionService) private readonly detection: DetectionService) {}

  /** The guard checks the permission; the service locks and re-reads actor, session and scope. */
  @Post(':id/exception-detection')
  @HttpCode(200)
  @RequirePermissions(DETECT_PERMISSION)
  async detect(@Req() req: ShopRequest, @Res() res: Response, @Param('id') id: string) {
    const actor = req.actorContext;
    // A session without a shop is refused before the id is looked at.
    if (!actor?.merchantId || !actor.userId || actor.merchantId !== req.merchantId)
      throw new CanonicalApiException(403, 'FORBIDDEN', 'Cần phiên làm việc của cửa hàng');
    const correlation_id = req.correlationId || normalizeCorrelationId();
    const { data, evaluated_at } = await this.detection.detect(actor, id);
    const body: ExceptionDetectionResponse = { data, meta: { correlation_id, evaluated_at } };
    res
      .status(200)
      .setHeader('Cache-Control', 'private, no-store')
      .setHeader('Content-Type', 'application/json; charset=utf-8')
      .end(JSON.stringify(body));
  }
}

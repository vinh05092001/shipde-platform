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
import type { IncomingMessage, ServerResponse } from 'node:http';
import { CanonicalApiException } from '../auth/auth.service';
import { PermissionsGuard, RbacSeedGuard, RequirePermissions } from '../rbac/rbac.guard';
import type { ActorContext } from '../rbac/rbac.dto';
import { RbacService } from '../rbac/rbac.service';
import { SessionGuard } from '../session/session.guard';
import { correlationOf, sendJson } from '../shipment-drafts/shipment-draft-http';
import { RETURN_SCAN_PERMISSION } from './return-scan-access';
import { nonIntegerFieldOf, throwScanBodyProblem } from './return-scan-body-parser';
import { ReturnScanErrorFilter } from './return-scan-error.filter';
import { ReturnConditionsService } from './return-conditions.service';

type ShopRequest = IncomingMessage & {
  merchantId?: string;
  correlationId?: string;
  actorContext?: ActorContext;
};

/**
 * FEAT-RET-03 A1: recordReturnCondition. A shop session and shipment:receive_return are required
 * (D5); the body is read by the /returns/scans reader (D8).
 */
@Controller('api/v1/returns/scans')
@UseGuards(RbacSeedGuard, SessionGuard, PermissionsGuard)
@UseFilters(ReturnScanErrorFilter)
export class ReturnConditionsController {
  constructor(
    @Inject(RbacService) private readonly rbac: RbacService,
    @Inject(ReturnConditionsService) private readonly conditions: ReturnConditionsService
  ) {}

  @Post(':receiptId/condition')
  @RequirePermissions(RETURN_SCAN_PERMISSION)
  async record(
    @Req() req: ShopRequest,
    @Res() res: ServerResponse,
    @Param('receiptId') receiptId: string,
    @Body() body: unknown,
    @Headers('idempotency-key') key: unknown
  ) {
    // A session without its own shop is refused before the path, the key or the body is looked at.
    const actor = req.actorContext ?? (await this.rbac.resolveActorFromSession(req));
    if (
      !req.merchantId ||
      !actor.userId ||
      actor.merchantId !== req.merchantId ||
      actor.role === 'PLATFORM_ADMIN'
    )
      throw new CanonicalApiException(403, 'FORBIDDEN', 'Cần phiên làm việc của cửa hàng');
    // Only now, after the guards and the shop check, is a malformed body answered (FEAT-RET-02 D4).
    throwScanBodyProblem(req);
    const cid = correlationOf(req, res);
    const nonInteger = nonIntegerFieldOf(req);
    sendJson(res, 201, await this.conditions.record(actor, receiptId, body, key, cid, nonInteger));
  }
}

import {
  Body,
  Controller,
  Get,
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
import { throwScanBodyProblem } from './return-scan-body-parser';
import { ReturnScanErrorFilter } from './return-scan-error.filter';
import { ReturnScansService } from './return-scans.service';

type ShopRequest = IncomingMessage & {
  merchantId?: string;
  correlationId?: string;
  actorContext?: ActorContext;
};

/**
 * FEAT-RET-02: scanReturn (A1) and getReturnScanReceipt (A2). A shop session and
 * shipment:receive_return are required (D4, D10).
 */
@Controller('api/v1/returns')
@UseGuards(RbacSeedGuard, SessionGuard, PermissionsGuard)
@UseFilters(ReturnScanErrorFilter)
export class ReturnScansController {
  constructor(
    @Inject(RbacService) private readonly rbac: RbacService,
    @Inject(ReturnScansService) private readonly scans: ReturnScansService
  ) {}

  /** A session without its own shop is refused before the key, the path or the body is looked at. */
  private async shopActor(req: ShopRequest): Promise<ActorContext> {
    const actor = req.actorContext ?? (await this.rbac.resolveActorFromSession(req));
    if (
      !req.merchantId ||
      !actor.userId ||
      actor.merchantId !== req.merchantId ||
      actor.role === 'PLATFORM_ADMIN'
    )
      throw new CanonicalApiException(403, 'FORBIDDEN', 'Cần phiên làm việc của cửa hàng');
    return actor;
  }

  @Post('scans')
  @RequirePermissions(RETURN_SCAN_PERMISSION)
  async scan(
    @Req() req: ShopRequest,
    @Res() res: ServerResponse,
    @Body() body: unknown,
    @Headers('idempotency-key') key: unknown
  ) {
    const actor = await this.shopActor(req);
    // Only now, after the guards and the shop check, is a malformed body answered (D4, D6).
    throwScanBodyProblem(req);
    const cid = correlationOf(req, res);
    sendJson(res, 201, await this.scans.scan(actor, body, key, cid));
  }

  /** D10: one receipt by id; 200, not cacheable, nothing written. */
  @Get('scans/:receiptId')
  @RequirePermissions(RETURN_SCAN_PERMISSION)
  async receipt(
    @Req() req: ShopRequest,
    @Res() res: ServerResponse,
    @Param('receiptId') receiptId: string
  ) {
    const actor = await this.shopActor(req);
    const cid = correlationOf(req, res);
    sendJson(res, 200, await this.scans.read(actor, receiptId, cid));
  }
}

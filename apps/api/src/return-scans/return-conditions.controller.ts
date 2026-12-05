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
import { nonIntegerFieldOf, throwScanBodyProblem } from './return-scan-body-parser';
import { ReturnScanErrorFilter } from './return-scan-error.filter';
import { ReturnConditionCorrectionsService } from './return-condition-corrections.service';
import { ReturnConditionsService } from './return-conditions.service';

type ShopRequest = IncomingMessage & {
  merchantId?: string;
  correlationId?: string;
  actorContext?: ActorContext;
};

/**
 * FEAT-RET-03: recordReturnCondition (A1), getReturnCondition and correctReturnCondition (A2). A
 * shop session and shipment:receive_return are required (D5); bodies are read by the /returns/scans
 * reader (D8).
 */
@Controller('api/v1/returns/scans')
@UseGuards(RbacSeedGuard, SessionGuard, PermissionsGuard)
@UseFilters(ReturnScanErrorFilter)
export class ReturnConditionsController {
  constructor(
    @Inject(RbacService) private readonly rbac: RbacService,
    @Inject(ReturnConditionsService) private readonly conditions: ReturnConditionsService,
    @Inject(ReturnConditionCorrectionsService)
    private readonly corrections: ReturnConditionCorrectionsService
  ) {}

  /** A session without its own shop is refused before the path, the key or the body is looked at. */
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

  @Post(':receiptId/condition')
  @RequirePermissions(RETURN_SCAN_PERMISSION)
  async record(
    @Req() req: ShopRequest,
    @Res() res: ServerResponse,
    @Param('receiptId') receiptId: string,
    @Body() body: unknown,
    @Headers('idempotency-key') key: unknown
  ) {
    const actor = await this.shopActor(req);
    // Only now, after the guards and the shop check, is a malformed body answered (FEAT-RET-02 D4).
    throwScanBodyProblem(req);
    const cid = correlationOf(req, res);
    const nonInteger = nonIntegerFieldOf(req);
    sendJson(res, 201, await this.conditions.record(actor, receiptId, body, key, cid, nonInteger));
  }

  /** D9: the checklist with its revision and corrections. A GET body is never read. */
  @Get(':receiptId/condition')
  @RequirePermissions(RETURN_SCAN_PERMISSION)
  async read(
    @Req() req: ShopRequest,
    @Res() res: ServerResponse,
    @Param('receiptId') receiptId: string
  ) {
    const actor = await this.shopActor(req);
    const cid = correlationOf(req, res);
    sendJson(res, 200, await this.corrections.read(actor, receiptId, cid));
  }

  /** D10–D12: a second person corrects the current revision; body problems after the guards. */
  @Post(':receiptId/condition/corrections')
  @RequirePermissions(RETURN_SCAN_PERMISSION)
  async correct(
    @Req() req: ShopRequest,
    @Res() res: ServerResponse,
    @Param('receiptId') receiptId: string,
    @Body() body: unknown,
    @Headers('idempotency-key') key: unknown
  ) {
    const actor = await this.shopActor(req);
    throwScanBodyProblem(req);
    const cid = correlationOf(req, res);
    const nonInteger = nonIntegerFieldOf(req);
    sendJson(
      res,
      200,
      await this.corrections.correct(actor, receiptId, body, key, cid, nonInteger)
    );
  }
}

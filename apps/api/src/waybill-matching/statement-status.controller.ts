import { Controller, Get, Inject, Param, Req, Res, UseFilters, UseGuards } from '@nestjs/common';
import type { Request, Response } from 'express';
import { normalizeCorrelationId } from '@shipde/config';
import { CarrierStatementsExceptionFilter } from '../carrier-statements/carrier-statements.filter';
import { send, shopActor } from '../manual-matching/manual-match.controller';
import { answerQueueBody } from '../manual-matching/manual-queue-guard';
import { queueImportId } from '../manual-matching/manual-queue-query';
import { PermissionsGuard, RbacSeedGuard, RequirePermissions } from '../rbac/rbac.guard';
import type { ActorContext } from '../rbac/rbac.dto';
import { SessionGuard } from '../session/session.guard';
import { StatementStatusService } from './statement-status.service';
import { MATCH_PERMISSION } from './waybill-match.service';

type StatusRequest = Request & { correlationId?: string; actorContext?: ActorContext };

/**
 * FEAT-MAT-04 A2: listStatementWaybillProcessingStatuses. Path and body guard: the FEAT-MAT-03
 * queue guard (manual-queue-guard.ts) covers this route too (D11).
 */
@Controller('api/v1/carrier-statements/imports')
@UseGuards(RbacSeedGuard, SessionGuard, PermissionsGuard)
@UseFilters(CarrierStatementsExceptionFilter)
export class StatementStatusController {
  constructor(@Inject(StatementStatusService) private readonly statuses: StatementStatusService) {}

  /** D10/D11: shop check, path id, then a refused body, then the snapshot read. */
  @Get(':importId/waybill-processing-statuses')
  @RequirePermissions(MATCH_PERMISSION)
  async list(@Req() req: StatusRequest, @Param('importId') importId: string, @Res() res: Response) {
    const actor = shopActor(req);
    const id = queueImportId(importId);
    if (answerQueueBody(req, res, 'Yêu cầu xem trạng thái xử lý vận đơn không nhận nội dung'))
      return;
    const correlationId = req.correlationId || normalizeCorrelationId();
    send(res, 200, await this.statuses.list(actor, id, req.originalUrl), correlationId);
  }
}

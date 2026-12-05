import { Controller, Get, Inject, Param, Req, Res, UseFilters, UseGuards } from '@nestjs/common';
import type { Request, Response } from 'express';
import { normalizeCorrelationId } from '@shipde/config';
import { CarrierStatementsExceptionFilter } from '../carrier-statements/carrier-statements.filter';
import { PermissionsGuard, RbacSeedGuard, RequirePermissions } from '../rbac/rbac.guard';
import type { ActorContext } from '../rbac/rbac.dto';
import { SessionGuard } from '../session/session.guard';
import { send, shopActor } from './manual-match.controller';
import { MATCH_PERMISSION } from './manual-match-rules';
import { answerQueueBody } from './manual-queue-guard';
import { queueImportId } from './manual-queue-query';
import { ManualQueueService } from './manual-queue.service';

type QueueRequest = Request & { correlationId?: string; actorContext?: ActorContext };

/** FEAT-MAT-03 A2: listManualMatchQueue. Path and body guard: manual-queue-guard.ts. */
@Controller('api/v1/carrier-statements/imports')
@UseGuards(RbacSeedGuard, SessionGuard, PermissionsGuard)
@UseFilters(CarrierStatementsExceptionFilter)
export class ManualQueueController {
  constructor(@Inject(ManualQueueService) private readonly queue: ManualQueueService) {}

  /** D11/D13: shop check, path id, then a refused body, then the snapshot read. */
  @Get(':importId/match-queue')
  @RequirePermissions(MATCH_PERMISSION)
  async list(@Req() req: QueueRequest, @Param('importId') importId: string, @Res() res: Response) {
    const actor = shopActor(req);
    const id = queueImportId(importId);
    if (answerQueueBody(req, res)) return;
    const correlationId = req.correlationId || normalizeCorrelationId();
    send(res, 200, await this.queue.list(actor, id, req.originalUrl), correlationId);
  }
}

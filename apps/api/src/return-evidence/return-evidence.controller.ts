import {
  Body,
  Controller,
  Get,
  Header,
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
import type {
  ReturnDirectEvidenceListResponse,
  ReturnDirectEvidenceResponse,
} from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { PermissionsGuard, RbacSeedGuard } from '../rbac/rbac.guard';
import type { ActorContext } from '../rbac/rbac.dto';
import { RbacService } from '../rbac/rbac.service';
import { SessionGuard } from '../session/session.guard';
import { extractClientIp } from '../utils/ip.util';
import { ReturnEvidenceReadService } from './return-evidence-read.service';
import { ReturnEvidenceExceptionFilter } from './return-evidence.filter';
import { ReturnEvidenceService } from './return-evidence.service';

type EvidenceRequest = Request &
  Parameters<RbacService['resolveActorFromSession']>[0] & {
    actorContext?: ActorContext;
    correlationId?: string;
  };

/** FEAT-RET-04: captureReturnDirectEvidence (A1) and listReturnDirectEvidence (A2). */
@Controller('api/v1/returns')
@UseGuards(RbacSeedGuard, SessionGuard, PermissionsGuard)
@UseFilters(ReturnEvidenceExceptionFilter)
export class ReturnEvidenceController {
  constructor(
    @Inject(ReturnEvidenceService) private readonly evidence: ReturnEvidenceService,
    @Inject(ReturnEvidenceReadService) private readonly reads: ReturnEvidenceReadService,
    @Inject(RbacService) private readonly rbac: RbacService
  ) {}

  private async shopActor(req: EvidenceRequest): Promise<ActorContext> {
    const actor = req.actorContext ?? (await this.rbac.resolveActorFromSession(req));
    // The tenant comes only from the session; a session without a shop is denied first.
    if (!actor?.merchantId || !actor.userId)
      throw new CanonicalApiException(403, 'FORBIDDEN', 'Cần phiên làm việc của cửa hàng');
    return actor;
  }

  /** A2 (D10): written with res.end so Express adds no ETag (no 304) on a private answer. */
  @Get(':return_id/direct-evidence')
  async list(
    @Param('return_id') returnId: string,
    @Req() req: EvidenceRequest,
    @Res() res: Response
  ): Promise<void> {
    const actor = await this.shopActor(req);
    const correlation_id = req.correlationId || normalizeCorrelationId();
    const data = await this.reads.list(actor, returnId, correlation_id);
    const payload: ReturnDirectEvidenceListResponse = {
      success: true,
      data,
      meta: { correlation_id },
    };
    res
      .status(200)
      .setHeader('Cache-Control', 'private, no-store')
      .setHeader('Content-Type', 'application/json; charset=utf-8')
      .end(JSON.stringify(payload));
  }

  @Post(':return_id/direct-evidence')
  @HttpCode(201)
  @Header('Cache-Control', 'private, no-store')
  async capture(
    @Param('return_id') returnId: string,
    @Req() req: EvidenceRequest,
    @Body() body: unknown
  ): Promise<ReturnDirectEvidenceResponse> {
    const actor = await this.shopActor(req);
    const correlation_id = req.correlationId || normalizeCorrelationId();
    const data = await this.evidence.capture(
      actor,
      returnId,
      body,
      extractClientIp(req),
      correlation_id,
      req.get('Idempotency-Key')
    );
    return { success: true, data, meta: { correlation_id } };
  }
}

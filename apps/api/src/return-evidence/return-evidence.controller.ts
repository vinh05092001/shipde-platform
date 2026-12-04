import {
  Body,
  Controller,
  Header,
  HttpCode,
  Inject,
  Param,
  Post,
  Req,
  UseFilters,
  UseGuards,
} from '@nestjs/common';
import type { Request } from 'express';
import { normalizeCorrelationId } from '@shipde/config';
import type { ReturnDirectEvidenceResponse } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { PermissionsGuard, RbacSeedGuard } from '../rbac/rbac.guard';
import type { ActorContext } from '../rbac/rbac.dto';
import { RbacService } from '../rbac/rbac.service';
import { SessionGuard } from '../session/session.guard';
import { extractClientIp } from '../utils/ip.util';
import { ReturnEvidenceExceptionFilter } from './return-evidence.filter';
import { ReturnEvidenceService } from './return-evidence.service';

type EvidenceRequest = Request &
  Parameters<RbacService['resolveActorFromSession']>[0] & {
    actorContext?: ActorContext;
    correlationId?: string;
  };

/** FEAT-RET-04 A1: captureReturnDirectEvidence. */
@Controller('api/v1/returns')
@UseGuards(RbacSeedGuard, SessionGuard, PermissionsGuard)
@UseFilters(ReturnEvidenceExceptionFilter)
export class ReturnEvidenceController {
  constructor(
    @Inject(ReturnEvidenceService) private readonly evidence: ReturnEvidenceService,
    @Inject(RbacService) private readonly rbac: RbacService
  ) {}

  @Post(':return_id/direct-evidence')
  @HttpCode(201)
  @Header('Cache-Control', 'private, no-store')
  async capture(
    @Param('return_id') returnId: string,
    @Req() req: EvidenceRequest,
    @Body() body: unknown
  ): Promise<ReturnDirectEvidenceResponse> {
    const actor = req.actorContext ?? (await this.rbac.resolveActorFromSession(req));
    // The tenant comes only from the session; a session without a shop is denied first.
    if (!actor?.merchantId || !actor.userId)
      throw new CanonicalApiException(403, 'FORBIDDEN', 'Cần phiên làm việc của cửa hàng');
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

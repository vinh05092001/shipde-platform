import { Controller, Get, Inject, Param, Req, Res, UseFilters, UseGuards } from '@nestjs/common';
import type { Request, Response } from 'express';
import { normalizeCorrelationId } from '@shipde/config';
import type { ClaimEvidenceChecklistResponse } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { OrderErrorFilter } from '../orders/order-error.filter';
import { PermissionsGuard, RbacSeedGuard, RequirePermissions } from '../rbac/rbac.guard';
import type { ActorContext } from '../rbac/rbac.dto';
import { SessionGuard } from '../session/session.guard';
import { ClaimEvidenceService, EVIDENCE_PERMISSION } from './claim-evidence.service';

type ShopRequest = Request & {
  merchantId?: string;
  correlationId?: string;
  actorContext?: ActorContext;
};

/** FEAT-CLM-02 A1: getClaimEvidence. The canonical /orders envelope filter is reused (D6). */
@Controller('api/v1/claims')
@UseGuards(RbacSeedGuard, SessionGuard, PermissionsGuard)
@UseFilters(OrderErrorFilter)
export class ClaimEvidenceController {
  constructor(@Inject(ClaimEvidenceService) private readonly evidence: ClaimEvidenceService) {}

  /** The guard checks the grant; a session without a shop is refused before the id is read. */
  @Get(':id/evidence')
  @RequirePermissions(EVIDENCE_PERMISSION)
  async read(@Req() req: ShopRequest, @Res() res: Response, @Param('id') id: string) {
    const actor = req.actorContext;
    if (!actor?.merchantId || !actor.userId || actor.merchantId !== req.merchantId)
      throw new CanonicalApiException(403, 'FORBIDDEN', 'Cần phiên làm việc của cửa hàng');
    const correlation_id = req.correlationId || normalizeCorrelationId();
    const { view, evaluated_at } = await this.evidence.read(actor, id);
    const body: ClaimEvidenceChecklistResponse = {
      data: view,
      meta: { correlation_id, evaluated_at },
    };
    // Written with res.end so Express adds no ETag: a cached 304 could hide new evidence.
    res
      .status(200)
      .setHeader('Cache-Control', 'private, no-store')
      .setHeader('Content-Type', 'application/json; charset=utf-8')
      .end(JSON.stringify(body));
  }
}

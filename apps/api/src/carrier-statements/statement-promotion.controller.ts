import { ThrottleBucket } from '../throttle/throttle.policy';
import { Controller, Inject, Param, Post, Req, Res, UseFilters, UseGuards } from '@nestjs/common';
import type { Request, Response } from 'express';
import { normalizeCorrelationId } from '@shipde/config';
import { CanonicalApiException } from '../auth/auth.service';
import { PermissionsGuard, RbacSeedGuard, RequirePermissions } from '../rbac/rbac.guard';
import type { ActorContext } from '../rbac/rbac.dto';
import { SessionGuard } from '../session/session.guard';
import { CarrierStatementsExceptionFilter } from './carrier-statements.filter';
import { IMPORT_PERMISSION, type StatementActor } from './carrier-statements.service';
import { promotionInput, readPromotionBody } from './statement-promotion-http';
import { StatementPromotionService } from './statement-promotion.service';

type PromotionRequest = Request & { correlationId?: string; actorContext?: ActorContext };

/** FEAT-IMP-04 A3: promoteCarrierStatementImport. */
@Controller('api/v1/carrier-statements')
@UseGuards(RbacSeedGuard, SessionGuard, PermissionsGuard)
@UseFilters(CarrierStatementsExceptionFilter)
export class StatementPromotionController {
  constructor(
    @Inject(StatementPromotionService) private readonly promotions: StatementPromotionService
  ) {}

  /** 201 for a new promotion, 200 with the stored result when the import was already promoted. */
  @Post('imports/:id/promotion')
  @ThrottleBucket('finance-write')
  @RequirePermissions(IMPORT_PERMISSION)
  async promote(@Req() req: PromotionRequest, @Param('id') id: string, @Res() res: Response) {
    const actor = req.actorContext;
    // D22: a session without its own shop is denied before the body is read.
    if (!actor?.merchantId || !actor.userId) {
      throw new CanonicalApiException(403, 'FORBIDDEN', 'Cần phiên làm việc của cửa hàng');
    }
    const input = promotionInput(await readPromotionBody(req));
    const correlation_id = req.correlationId || normalizeCorrelationId();
    const result = await this.promotions.promote(
      actor as StatementActor,
      id,
      input.period_id,
      correlation_id
    );
    res
      .status(result.created ? 201 : 200)
      .setHeader('Cache-Control', 'private, no-store')
      .setHeader('Content-Type', 'application/json; charset=utf-8')
      .end(JSON.stringify({ data: result.data, meta: { correlation_id } }));
  }
}

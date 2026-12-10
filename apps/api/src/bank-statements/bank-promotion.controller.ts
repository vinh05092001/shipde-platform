import { ThrottleBucket } from '../throttle/throttle.policy';
import { Controller, Inject, Param, Post, Req, Res, UseFilters, UseGuards } from '@nestjs/common';
import type { Request, Response } from 'express';
import { normalizeCorrelationId } from '@shipde/config';
import { CanonicalApiException } from '../auth/auth.service';
import { PermissionsGuard, RbacSeedGuard, RequirePermissions } from '../rbac/rbac.guard';
import type { ActorContext } from '../rbac/rbac.dto';
import { SessionGuard } from '../session/session.guard';
import { BankPromotionService } from './bank-promotion.service';
import { BankStatementsExceptionFilter } from './bank-statements.filter';
import { IMPORT_PERMISSION, type BankActor } from './bank-statements.service';

type PromotionRequest = Request & { correlationId?: string; actorContext?: ActorContext };

/** FEAT-IMP-05 A3: promoteBankStatementImport. */
@Controller('api/v1/bank-statements')
@UseGuards(RbacSeedGuard, SessionGuard, PermissionsGuard)
@UseFilters(BankStatementsExceptionFilter)
export class BankPromotionController {
  constructor(@Inject(BankPromotionService) private readonly promotions: BankPromotionService) {}

  /** 201 for a new promotion, 200 with the stored promotion when the import was already promoted. */
  @Post('imports/:import_id/promotion')
  @ThrottleBucket('finance-write')
  @RequirePermissions(IMPORT_PERMISSION)
  async promote(
    @Req() req: PromotionRequest,
    @Param('import_id') importId: string,
    @Res() res: Response
  ) {
    const actor = req.actorContext;
    // D18: a session without its own shop is denied before the import id is looked at.
    if (!actor?.merchantId || !actor.userId) {
      throw new CanonicalApiException(403, 'FORBIDDEN', 'Cần phiên làm việc của cửa hàng');
    }
    const correlation_id = req.correlationId || normalizeCorrelationId();
    const result = await this.promotions.promote(actor as BankActor, importId, correlation_id);
    res
      .status(result.created ? 201 : 200)
      .setHeader('Cache-Control', 'private, no-store')
      .setHeader('Content-Type', 'application/json; charset=utf-8')
      .end(JSON.stringify({ data: result.data, meta: { correlation_id } }));
  }
}

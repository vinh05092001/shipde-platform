import { Body, Controller, Inject, Post, Req, Res, UseFilters, UseGuards } from '@nestjs/common';
import type { Request, Response } from 'express';
import { normalizeCorrelationId } from '@shipde/config';
import { CanonicalApiException } from '../auth/auth.service';
import { PermissionsGuard, RbacSeedGuard, RequirePermissions } from '../rbac/rbac.guard';
import type { ActorContext } from '../rbac/rbac.dto';
import { SessionGuard } from '../session/session.guard';
import { CarrierStatementsExceptionFilter } from './carrier-statements.filter';
import {
  CarrierStatementsService,
  IMPORT_PERMISSION,
  type StatementActor,
} from './carrier-statements.service';
import { statementImportInput } from './statement-input';

type StatementRequest = Request & { correlationId?: string; actorContext?: ActorContext };

/** FEAT-IMP-04 A1: importCarrierStatement. */
@Controller('api/v1/carrier-statements')
@UseGuards(RbacSeedGuard, SessionGuard, PermissionsGuard)
@UseFilters(CarrierStatementsExceptionFilter)
export class CarrierStatementsController {
  constructor(
    @Inject(CarrierStatementsService) private readonly statements: CarrierStatementsService
  ) {}

  /** 201 for a new import, 200 with the stored import when the same file was already imported. */
  @Post('imports')
  @RequirePermissions(IMPORT_PERMISSION)
  async importStatement(@Req() req: StatementRequest, @Body() body: unknown, @Res() res: Response) {
    const actor = req.actorContext;
    // A session without its own shop is denied before the body is looked at.
    if (!actor?.merchantId || !actor.userId) {
      throw new CanonicalApiException(403, 'FORBIDDEN', 'Cần phiên làm việc của cửa hàng');
    }
    const input = statementImportInput(body);
    const correlation_id = req.correlationId || normalizeCorrelationId();
    const result = await this.statements.importStatement(
      actor as StatementActor,
      input,
      correlation_id
    );
    res
      .status(result.created ? 201 : 200)
      .setHeader('Cache-Control', 'private, no-store')
      .setHeader('Content-Type', 'application/json; charset=utf-8')
      .end(JSON.stringify({ data: result.data, meta: { correlation_id } }));
  }
}

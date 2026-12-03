import { Body, Controller, Inject, Post, Req, Res, UseFilters, UseGuards } from '@nestjs/common';
import type { Request, Response } from 'express';
import { normalizeCorrelationId } from '@shipde/config';
import { CanonicalApiException } from '../auth/auth.service';
import { BankStatementsExceptionFilter } from '../bank-statements/bank-statements.filter';
import { PermissionsGuard, RbacSeedGuard, RequirePermissions } from '../rbac/rbac.guard';
import type { ActorContext } from '../rbac/rbac.dto';
import { SessionGuard } from '../session/session.guard';
import { allocationInput } from './allocation-input';
import {
  ALLOCATE_PERMISSION,
  BankAllocationsService,
  type AllocationActor,
} from './bank-allocations.service';

type AllocationRequest = Request & { correlationId?: string; actorContext?: ActorContext };

/** FEAT-BNK-03 A1: allocateBankLine. */
@Controller('api/v1/bank-allocations')
@UseGuards(RbacSeedGuard, SessionGuard, PermissionsGuard)
@UseFilters(BankStatementsExceptionFilter)
export class BankAllocationsController {
  constructor(
    @Inject(BankAllocationsService) private readonly allocations: BankAllocationsService
  ) {}

  /** 201 for a new link, 200 when the same link with the same amount already exists. */
  @Post()
  @RequirePermissions(ALLOCATE_PERMISSION)
  async allocate(@Req() req: AllocationRequest, @Body() body: unknown, @Res() res: Response) {
    const actor = req.actorContext;
    // A session without its own shop is denied before the body is looked at.
    if (!actor?.merchantId || !actor.userId) {
      throw new CanonicalApiException(403, 'FORBIDDEN', 'Cần phiên làm việc của cửa hàng');
    }
    const input = allocationInput(body);
    const correlation_id = req.correlationId || normalizeCorrelationId();
    const result = await this.allocations.allocate(actor as AllocationActor, input, correlation_id);
    res
      .status(result.created ? 201 : 200)
      .setHeader('Cache-Control', 'private, no-store')
      .setHeader('Content-Type', 'application/json; charset=utf-8')
      .end(JSON.stringify({ data: result.data, meta: { correlation_id } }));
  }
}

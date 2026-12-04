import { Controller, Inject, Post, Req, Res, UseFilters, UseGuards } from '@nestjs/common';
import type { Request, Response } from 'express';
import { normalizeCorrelationId } from '@shipde/config';
import { CanonicalApiException } from '../auth/auth.service';
import { BankBodyError, type BankBodyRequest } from '../bank-statements/bank-statement-body-parser';
import { BankStatementsExceptionFilter } from '../bank-statements/bank-statements.filter';
import { PermissionsGuard, RbacSeedGuard, RequirePermissions } from '../rbac/rbac.guard';
import type { ActorContext } from '../rbac/rbac.dto';
import { SessionGuard } from '../session/session.guard';
import { readAllocationBody } from './allocation-body-parser';
import { allocationInput } from './allocation-input';
import {
  ALLOCATE_PERMISSION,
  BankAllocationsService,
  type AllocationActor,
} from './bank-allocations.service';

type AllocationRequest = Request &
  BankBodyRequest & { correlationId?: string; actorContext?: ActorContext };

/** D3: the canonical 400/413 for a body that cannot be used; the submitted text is never echoed. */
async function readBody(req: AllocationRequest): Promise<unknown> {
  try {
    return await readAllocationBody(req);
  } catch (error) {
    const tooLarge = error instanceof BankBodyError && error.code === 'TOO_LONG';
    const code = tooLarge ? 'TOO_LONG' : 'INVALID_JSON';
    const message = 'Nội dung yêu cầu không hợp lệ';
    throw new CanonicalApiException(
      tooLarge ? 413 : 400,
      tooLarge ? 'PAYLOAD_TOO_LARGE' : 'VALIDATION_ERROR',
      message,
      false,
      undefined,
      [{ field: 'body', code, message }]
    );
  }
}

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
  async allocate(@Req() req: AllocationRequest, @Res() res: Response) {
    const actor = req.actorContext;
    // D7: a session without its own shop is denied before the body is read.
    if (!actor?.merchantId || !actor.userId) {
      throw new CanonicalApiException(403, 'FORBIDDEN', 'Cần phiên làm việc của cửa hàng');
    }
    const input = allocationInput(await readBody(req));
    const correlation_id = req.correlationId || normalizeCorrelationId();
    const result = await this.allocations.allocate(actor as AllocationActor, input, correlation_id);
    res
      .status(result.created ? 201 : 200)
      .setHeader('Cache-Control', 'private, no-store')
      .setHeader('Content-Type', 'application/json; charset=utf-8')
      .end(JSON.stringify({ data: result.data, meta: { correlation_id } }));
  }
}

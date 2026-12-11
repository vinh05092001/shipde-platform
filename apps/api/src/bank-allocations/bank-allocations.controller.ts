import { ThrottleBucket } from '../throttle/throttle.policy';
import {
  Controller,
  Get,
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
import { CanonicalApiException } from '../auth/auth.service';
import { UUID } from '../bank-statements/bank-statement-input';
import { BankBodyError, type BankBodyRequest } from '../bank-statements/bank-statement-body-parser';
import { BankStatementsExceptionFilter } from '../bank-statements/bank-statements.filter';
import { PermissionsGuard, RbacSeedGuard, RequirePermissions } from '../rbac/rbac.guard';
import type { ActorContext } from '../rbac/rbac.dto';
import { SessionGuard } from '../session/session.guard';
import { readAllocationBody } from './allocation-body-parser';
import { allocationIdempotencyKey, allocationInput } from './allocation-input';
import { allocationListQuery } from './allocation-list-input';
import { AllocationListService } from './allocation-list.service';
import { reversalInput } from './allocation-reversal-input';
import { AllocationReversalService, REVERSE_PERMISSIONS } from './allocation-reversal.service';
import { notFound } from './allocation-scope';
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

function send(res: Response, status: number, body: unknown): void {
  res
    .status(status)
    .setHeader('Cache-Control', 'private, no-store')
    .setHeader('Content-Type', 'application/json; charset=utf-8')
    .end(JSON.stringify(body));
}

/** D7: a session without its own shop is denied before the body or the query is read. */
function shopActor(req: AllocationRequest): AllocationActor {
  const actor = req.actorContext;
  if (!actor?.merchantId || !actor.userId) {
    throw new CanonicalApiException(403, 'FORBIDDEN', 'Cần phiên làm việc của cửa hàng');
  }
  return actor as AllocationActor;
}

/** FEAT-BNK-03 A1: allocateBankLine; A2: listBankAllocations, reverseBankAllocation. */
@Controller('api/v1/bank-allocations')
@UseGuards(RbacSeedGuard, SessionGuard, PermissionsGuard)
@UseFilters(BankStatementsExceptionFilter)
export class BankAllocationsController {
  constructor(
    @Inject(BankAllocationsService) private readonly allocations: BankAllocationsService,
    @Inject(AllocationListService) private readonly lists: AllocationListService,
    @Inject(AllocationReversalService) private readonly reversals: AllocationReversalService
  ) {}

  /** 201 for a new link; 200 for an accepted replay or an equivalent live link. */
  @Post()
  @ThrottleBucket('finance-write')
  @RequirePermissions(ALLOCATE_PERMISSION)
  async allocate(@Req() req: AllocationRequest, @Res() res: Response) {
    const actor = shopActor(req);
    const input = allocationInput(await readBody(req));
    const correlation_id = req.correlationId || normalizeCorrelationId();
    const key = allocationIdempotencyKey(req.headers['idempotency-key']);
    const result = await this.allocations.allocate(actor, input, key, correlation_id);
    send(res, result.created ? 201 : 200, { data: result.data, meta: { correlation_id } });
  }

  /** D11: one bank line's or one batch's live links with that side's totals. */
  @Get()
  @RequirePermissions(ALLOCATE_PERMISSION)
  async list(@Req() req: AllocationRequest, @Res() res: Response) {
    const actor = shopActor(req);
    const query = allocationListQuery((req.query ?? {}) as Record<string, unknown>);
    const correlation_id = req.correlationId || normalizeCorrelationId();
    const data = await this.lists.list(actor, query);
    send(res, 200, { data, meta: { correlation_id } });
  }

  /** D12–D15: a Finance approver reverses a link; 200 for a new reversal and for a replay. */
  @Post(':id/reverse')
  @ThrottleBucket('finance-write')
  @RequirePermissions(...REVERSE_PERMISSIONS)
  async reverse(@Req() req: AllocationRequest, @Res() res: Response, @Param('id') id: unknown) {
    const actor = shopActor(req);
    if (typeof id !== 'string' || !UUID.test(id)) notFound('allocation_id');
    const input = reversalInput(await readBody(req));
    const correlation_id = req.correlationId || normalizeCorrelationId();
    const result = await this.reversals.reverse(actor, id.toLowerCase(), input, correlation_id);
    send(res, 200, { data: result.data, meta: { correlation_id } });
  }
}

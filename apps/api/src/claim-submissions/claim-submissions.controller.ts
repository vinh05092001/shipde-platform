import {
  Body,
  Controller,
  Headers,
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
import { CanonicalApiException } from '../auth/auth.service';
import { OrderErrorFilter } from '../orders/order-error.filter';
import { PermissionsGuard, RbacSeedGuard, RequirePermissions } from '../rbac/rbac.guard';
import type { ActorContext } from '../rbac/rbac.dto';
import { SessionGuard } from '../session/session.guard';
import { raiseSubmitBodyError, type SubmitBodyError } from './claim-submission-http';
import { submitInput } from './claim-submission-input';
import { ClaimSubmissionsService, SUBMIT_PERMISSION } from './claim-submissions.service';

type ClaimRequest = Request & {
  correlationId?: string;
  actorContext?: ActorContext;
  claimSubmitBodyError?: SubmitBodyError;
};

/** FEAT-CLM-03 A1: confirm-first claim submission. The canonical envelope comes from the filter. */
@Controller('api/v1/claims')
@UseGuards(RbacSeedGuard, SessionGuard, PermissionsGuard)
@UseFilters(OrderErrorFilter)
export class ClaimSubmissionsController {
  constructor(
    @Inject(ClaimSubmissionsService) private readonly submissions: ClaimSubmissionsService
  ) {}

  @Post(':id/submit')
  @HttpCode(200)
  @RequirePermissions(SUBMIT_PERMISSION)
  async submit(
    @Req() req: ClaimRequest,
    @Param('id') id: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() body: unknown
  ) {
    // A session without a shop is refused before the id, key or body is looked at.
    const actor = req.actorContext;
    if (!actor?.merchantId || !actor.userId)
      throw new CanonicalApiException(403, 'FORBIDDEN', 'Cần phiên làm việc của cửa hàng');
    const correlation_id = req.correlationId || normalizeCorrelationId();
    // D1: a body the reader refused (400/413) is raised only now, after 401/403.
    raiseSubmitBodyError(req);
    const input = submitInput(body, key);
    const { data, replayed } = await this.submissions.submit(actor, id, input.key, correlation_id);
    return { data, meta: { correlation_id, replayed } };
  }
}

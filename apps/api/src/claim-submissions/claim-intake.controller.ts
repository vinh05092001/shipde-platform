import {
  Body,
  Controller,
  Headers,
  Header,
  Inject,
  Post,
  Req,
  UseFilters,
  UseGuards,
} from '@nestjs/common';
import type { Request } from 'express';
import { normalizeCorrelationId } from '@shipde/config';
import { CanonicalApiException } from '../auth/auth.service';
import { OrderErrorFilter } from '../orders/order-error.filter';
import type { ActorContext } from '../rbac/rbac.dto';
import { PermissionsGuard, RbacSeedGuard, RequirePermissions } from '../rbac/rbac.guard';
import { SessionGuard } from '../session/session.guard';
import { SUBMIT_PERMISSION } from './claim-submissions.service';
import { raiseSubmitBodyError, type SubmitBodyError } from './claim-submission-http';
import { intakeInput } from './claim-intake-input';
import { ClaimIntakeService } from './claim-intake.service';

@Controller('api/v1/claims')
@UseGuards(RbacSeedGuard, SessionGuard, PermissionsGuard)
@UseFilters(OrderErrorFilter)
export class ClaimIntakeController {
  constructor(@Inject(ClaimIntakeService) private readonly intake: ClaimIntakeService) {}

  @Post()
  @Header('Cache-Control', 'private, no-store')
  @RequirePermissions(SUBMIT_PERMISSION)
  async create(
    @Req() req: Request & {
      correlationId?: string;
      actorContext?: ActorContext;
      claimSubmitBodyError?: SubmitBodyError;
    },
    @Headers('idempotency-key') key: string | undefined,
    @Body() body: unknown
  ) {
    const actor = req.actorContext;
    if (!actor?.merchantId || !actor.userId)
      throw new CanonicalApiException(403, 'FORBIDDEN', 'Cần phiên làm việc của cửa hàng');
    const correlation_id = req.correlationId || normalizeCorrelationId();
    raiseSubmitBodyError(req);
    const { data, replayed } = await this.intake.create(
      actor,
      intakeInput(body, key),
      correlation_id
    );
    return { data, meta: { correlation_id, replayed } };
  }
}

import { Controller, Inject, Post, Req, Res, UseFilters, UseGuards } from '@nestjs/common';
import type { Request, Response } from 'express';
import { normalizeCorrelationId } from '@shipde/config';
import type { BillingAdjustmentResponse } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import type { BankBodyRequest } from '../bank-statements/bank-statement-body-parser';
import { OrderErrorFilter } from '../orders/order-error.filter';
import { PermissionsGuard, RbacSeedGuard, RequirePermissions } from '../rbac/rbac.guard';
import type { ActorContext } from '../rbac/rbac.dto';
import { SessionGuard } from '../session/session.guard';
import { BILLING_PERMISSION, type BillingActor } from './billing.service';
import { readAdjustmentBody } from './usage-adjustment-body';
import { adjustmentInput } from './usage-adjustment-input';
import { UsageAdjustmentService } from './usage-adjustment.service';

type AdjustRequest = Request &
  BankBodyRequest & { merchantId?: string; correlationId?: string; actorContext?: ActorContext };

/** FEAT-BIL-02 A2: adjustBillableEvent, with the FEAT-BIL-01 guards, filter and no-store writer. */
@Controller('api/v1/billing')
@UseGuards(RbacSeedGuard, SessionGuard, PermissionsGuard)
@UseFilters(OrderErrorFilter)
export class UsageAdjustmentController {
  constructor(
    @Inject(UsageAdjustmentService) private readonly adjustments: UsageAdjustmentService
  ) {}

  /** D14: 201 for a new adjustment, 200 when the same key and request replay the stored one. */
  @Post('adjustments')
  @RequirePermissions(BILLING_PERMISSION)
  async adjust(@Req() req: AdjustRequest, @Res() res: Response) {
    const actor = req.actorContext;
    // A session without its own shop is refused before the body is read (D9, D15).
    if (!actor?.merchantId || !actor.userId || actor.merchantId !== req.merchantId)
      throw new CanonicalApiException(403, 'FORBIDDEN', 'Cần phiên làm việc của cửa hàng');
    // The body is read outside the transaction; a refused body is raised only after the service has
    // re-authorized the actor, together with the header and field checks.
    const body = await readAdjustmentBody(req).then(
      (value) => ({ value }),
      (error: unknown) => ({ error })
    );
    const input = () => {
      if ('error' in body) throw body.error;
      return adjustmentInput(body.value, req.headers['idempotency-key']);
    };
    const correlation_id = req.correlationId || normalizeCorrelationId();
    const result = await this.adjustments.adjust(actor as BillingActor, input, correlation_id);
    const payload: BillingAdjustmentResponse = { data: result.data, meta: { correlation_id } };
    res
      .status(result.created ? 201 : 200)
      .setHeader('Cache-Control', 'private, no-store')
      .setHeader('Content-Type', 'application/json; charset=utf-8')
      .end(JSON.stringify(payload));
  }
}

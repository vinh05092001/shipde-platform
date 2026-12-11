import { ThrottleBucket } from '../throttle/throttle.policy';
import { Controller, Inject, Param, Post, Req, Res, UseFilters, UseGuards } from '@nestjs/common';
import type { Request, Response } from 'express';
import { normalizeCorrelationId } from '@shipde/config';
import type { BillingAdjustmentResponse } from '@shipde/contracts';
import { AdminAuthGuard } from '../auth/admin-auth.guard';
import type { BankBodyRequest } from '../bank-statements/bank-statement-body-parser';
import { OrderErrorFilter } from '../orders/order-error.filter';
import { readAdjustmentBody } from './usage-adjustment-body';
import { adjustmentInput } from './usage-adjustment-input';
import { type AdjustmentOperator, UsageAdjustmentService } from './usage-adjustment.service';

type AdjustRequest = Request & BankBodyRequest & AdjustmentOperator & { correlationId?: string };

/**
 * FEAT-BIL-02 A2, review-0912 P1-4: adjustBillableEvent is a platform operation. AdminAuthGuard
 * admits only an active, shopless PLATFORM_ADMIN session; the shop route it replaces is gone, so a
 * shop session cannot waive its own charges.
 */
@Controller('api/v1/admin/shops/:merchantId/billing')
@UseGuards(AdminAuthGuard)
@UseFilters(OrderErrorFilter)
export class UsageAdjustmentController {
  constructor(
    @Inject(UsageAdjustmentService) private readonly adjustments: UsageAdjustmentService
  ) {}

  /** D14: 201 for a new adjustment, 200 when the same key and request replay the stored one. */
  @Post('adjustments')
  @ThrottleBucket('finance-write')
  async adjust(
    @Param('merchantId') merchantId: string,
    @Req() req: AdjustRequest,
    @Res() res: Response
  ) {
    // The body is read outside the transaction; a refused body is raised only after the service has
    // re-authorized the operator, together with the header and field checks.
    const body = await readAdjustmentBody(req).then(
      (value) => ({ value }),
      (error: unknown) => ({ error })
    );
    const input = () => {
      if ('error' in body) throw body.error;
      return adjustmentInput(body.value, req.headers['idempotency-key']);
    };
    const operator: AdjustmentOperator = {
      userId: req.userId,
      sessionId: req.sessionId,
      sessionTokenHash: req.sessionTokenHash,
    };
    const correlation_id = req.correlationId || normalizeCorrelationId();
    const result = await this.adjustments.adjust(operator, merchantId, input, correlation_id);
    const payload: BillingAdjustmentResponse = { data: result.data, meta: { correlation_id } };
    res
      .status(result.created ? 201 : 200)
      .setHeader('Cache-Control', 'private, no-store')
      .setHeader('Content-Type', 'application/json; charset=utf-8')
      .end(JSON.stringify(payload));
  }
}

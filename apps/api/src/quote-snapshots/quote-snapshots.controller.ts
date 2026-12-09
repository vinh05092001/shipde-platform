import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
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
import { ORDER_VIEW } from '../orders/order-scope';
import { QuotesErrorFilter } from '../quotes/quotes-error.filter';
import { PermissionsGuard, RbacSeedGuard, RequirePermissions } from '../rbac/rbac.guard';
import type { ActorContext } from '../rbac/rbac.dto';
import { RbacService } from '../rbac/rbac.service';
import { SessionGuard } from '../session/session.guard';
import { SELECT_PERMISSIONS } from './quote-selection-access';
import { quoteSelectionInput } from './quote-selection-input';
import { QuoteSelectionService } from './quote-selection.service';
import { ShopLifecycleGuard } from '../shop-lifecycle/shop-lifecycle.guard';

type ShopRequest = Request & {
  correlationId?: string;
  actorContext?: ActorContext;
  userId?: string;
  merchantId?: string;
  sessionId?: string;
};

/** FEAT-QTE-03 A2: choose a live carrier price for an order (D10) and read the snapshot (D14). */
@Controller('api/v1')
@UseGuards(RbacSeedGuard, SessionGuard, PermissionsGuard)
@UseFilters(QuotesErrorFilter)
export class QuoteSnapshotsController {
  constructor(
    @Inject(QuoteSelectionService) private readonly selection: QuoteSelectionService,
    @Inject(RbacService) private readonly rbac: RbacService
  ) {}

  private async actor(req: ShopRequest): Promise<ActorContext> {
    const actor = req.actorContext ?? (await this.rbac.resolveActorFromSession(req));
    if (!actor?.merchantId || !actor.userId) {
      throw new CanonicalApiException(403, 'FORBIDDEN', 'Cần phiên làm việc của cửa hàng');
    }
    return actor;
  }

  @UseGuards(ShopLifecycleGuard)
  @Post('orders/:id/quote-snapshots')
  @RequirePermissions(...SELECT_PERMISSIONS)
  async capture(
    @Param('id') id: string,
    @Body() body: unknown,
    @Headers('idempotency-key') key: unknown,
    @Req() req: ShopRequest,
    @Res({ passthrough: true }) res: Response
  ) {
    const correlation_id = req.correlationId || normalizeCorrelationId();
    const input = quoteSelectionInput(body, key);
    const result = await this.selection.select(await this.actor(req), id, input, correlation_id);
    res.status(result.replayed ? 200 : 201).setHeader('Cache-Control', 'private, no-store');
    return { data: result.snapshot, meta: { correlation_id } };
  }

  @Get('quote-snapshots/:id')
  @HttpCode(200)
  @RequirePermissions(ORDER_VIEW)
  async read(
    @Param('id') id: string,
    @Req() req: ShopRequest,
    @Res({ passthrough: true }) res: Response
  ) {
    const correlation_id = req.correlationId || normalizeCorrelationId();
    const data = await this.selection.read(await this.actor(req), id);
    res.setHeader('Cache-Control', 'private, no-store');
    return { data, meta: { correlation_id } };
  }
}

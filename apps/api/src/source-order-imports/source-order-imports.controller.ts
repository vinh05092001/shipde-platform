import { ThrottleBucket } from '../throttle/throttle.policy';
import { createHash } from 'node:crypto';
import {
  Controller,
  Header,
  HttpCode,
  Inject,
  Post,
  Req,
  Res,
  UseFilters,
  UseGuards,
} from '@nestjs/common';
import type { Response } from 'express';
import { normalizeCorrelationId } from '@shipde/config';
import type { components } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { OrderErrorFilter } from '../orders/order-error.filter';
import { ORDER_CREATE } from '../orders/order-scope';
import { PermissionsGuard, RbacSeedGuard, RequirePermissions } from '../rbac/rbac.guard';
import type { ActorContext } from '../rbac/rbac.dto';
import { RbacService } from '../rbac/rbac.service';
import { SessionGuard } from '../session/session.guard';
import { csvBodyError, type CsvBody } from './source-order-body-reader';
import { profileSourceOrders } from './source-order-profile';
import { stagingFileName } from './source-order-staging';
import { SourceOrderStagingService, type StagingActor } from './source-order-staging.service';
import { ShopLifecycleGuard } from '../shop-lifecycle/shop-lifecycle.guard';

type ProfileEnvelope = components['schemas']['SourceOrderImportProfileEnvelope'];

type ShopRequest = {
  merchantId?: string;
  correlationId?: string;
  actorContext?: ActorContext;
  sourceOrderCsv?: CsvBody;
  query?: Record<string, unknown>;
};

/**
 * FEAT-IMP-03 source-order file import. A1 profiles a file against the canonical template and
 * returns its quality metrics without storing anything (D1, D2); A2 stages the file as a revision
 * with every row and its lineage (D9–D14).
 */
@Controller('api/v1/imports/source-orders')
@UseGuards(RbacSeedGuard, SessionGuard, PermissionsGuard)
@UseFilters(OrderErrorFilter)
export class SourceOrderImportsController {
  constructor(
    @Inject(RbacService) private readonly rbac: RbacService,
    @Inject(SourceOrderStagingService) private readonly staging: SourceOrderStagingService
  ) {}

  /** A shop session, then the body's own problem, if any (D2, D7, D13). */
  private async shopCsv(req: ShopRequest) {
    // A shop session first: a session without its own shop, or a platform admin, is refused
    // before the file is looked at.
    const actor = req.actorContext ?? (await this.rbac.resolveActorFromSession(req));
    if (!req.merchantId || actor.merchantId !== req.merchantId || actor.role === 'PLATFORM_ADMIN')
      throw new CanonicalApiException(403, 'FORBIDDEN', 'Cần phiên làm việc của cửa hàng');
    // Only now is the body's own problem, if any, answered (D2, D7).
    const csv = req.sourceOrderCsv ?? { problem: 'not_csv' as const };
    if (csv.problem) throw csvBodyError(csv.problem);
    return { actor, csv };
  }

  /** A2: 201 for a new revision, 200 with the stored one when the same bytes were staged (D12). */
  @UseGuards(ShopLifecycleGuard)
  @Post()
  @ThrottleBucket('bulk')
  @RequirePermissions(ORDER_CREATE)
  async stage(@Req() req: ShopRequest, @Res() res: Response) {
    const { actor, csv } = await this.shopCsv(req);
    if (!actor.userId)
      throw new CanonicalApiException(403, 'FORBIDDEN', 'Cần phiên làm việc của cửa hàng');
    const fileName = stagingFileName(req.query?.file_name);
    const correlation_id = normalizeCorrelationId(req.correlationId);
    const result = await this.staging.stage(
      actor as StagingActor,
      { bytes: csv.bytes, text: csv.text, fileName },
      correlation_id
    );
    res
      .status(result.created ? 201 : 200)
      .setHeader('Cache-Control', 'private, no-store')
      .setHeader('Content-Type', 'application/json; charset=utf-8')
      .end(JSON.stringify({ data: result.data, meta: { correlation_id } }));
  }

  @Post('profile')
  @ThrottleBucket('bulk')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  @RequirePermissions(ORDER_CREATE)
  async profile(@Req() req: ShopRequest): Promise<ProfileEnvelope> {
    const { csv } = await this.shopCsv(req);
    const profile = profileSourceOrders(csv.text);
    return {
      data: {
        file_sha256: createHash('sha256').update(csv.bytes).digest('hex'),
        file_bytes: csv.bytes.length,
        ...profile,
      },
      meta: { correlation_id: normalizeCorrelationId(req.correlationId) },
    };
  }
}

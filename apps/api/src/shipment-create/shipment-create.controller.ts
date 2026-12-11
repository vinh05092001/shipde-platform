import { ThrottleBucket } from '../throttle/throttle.policy';
import {
  Body,
  Controller,
  Get,
  Headers,
  Inject,
  Param,
  Post,
  Req,
  Res,
  UseFilters,
  UseGuards,
} from '@nestjs/common';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { CanonicalApiException } from '../auth/auth.service';
import { PermissionsGuard, RbacSeedGuard, RequirePermissions } from '../rbac/rbac.guard';
import type { ActorContext } from '../rbac/rbac.dto';
import { RbacService } from '../rbac/rbac.service';
import { SessionGuard } from '../session/session.guard';
import { SHIPMENT_DRAFT_PERMISSION } from '../shipment-drafts/shipment-draft-access';
import { ShipmentDraftErrorFilter } from '../shipment-drafts/shipment-draft-error.filter';
import { correlationOf, sendJson } from '../shipment-drafts/shipment-draft-http';
import { ShipmentBulkCreateJobService } from './shipment-bulk-create-job.service';
import { ShipmentBulkCreateService } from './shipment-bulk-create.service';
import { ShipmentManualSettleService } from './shipment-create-manual';
import { ShipmentCreateService } from './shipment-create.service';
import { ShopLifecycleGuard } from '../shop-lifecycle/shop-lifecycle.guard';

type ShopRequest = IncomingMessage & {
  merchantId?: string;
  correlationId?: string;
  actorContext?: ActorContext;
};

/**
 * FEAT-SHP-02 create command on a draft. A shop session and shipment:create_update ("Create/update
 * shipment" in the RBAC matrix) come first, before the path id, key or body is looked at.
 */
@Controller('api/v1/shipment-drafts')
@UseGuards(RbacSeedGuard, SessionGuard, PermissionsGuard)
@UseFilters(ShipmentDraftErrorFilter)
export class ShipmentCreateController {
  constructor(
    @Inject(RbacService) private readonly rbac: RbacService,
    @Inject(ShipmentCreateService) private readonly commands: ShipmentCreateService,
    @Inject(ShipmentBulkCreateService) private readonly bulk: ShipmentBulkCreateService,
    @Inject(ShipmentBulkCreateJobService) private readonly jobs: ShipmentBulkCreateJobService,
    @Inject(ShipmentManualSettleService) private readonly manual: ShipmentManualSettleService
  ) {}

  /** FEAT-SHP-03: many drafts in one request, one outcome per row (no all-or-nothing answer). */
  @UseGuards(ShopLifecycleGuard)
  @Post('bulk-create')
  @ThrottleBucket('bulk')
  @RequirePermissions(SHIPMENT_DRAFT_PERMISSION)
  async bulkCreate(
    @Req() req: ShopRequest,
    @Res() res: ServerResponse,
    @Body() body: unknown,
    @Headers('idempotency-key') key: unknown
  ) {
    const actor = await this.shopActor(req);
    const cid = correlationOf(req, res);
    sendJson(res, 200, await this.bulk.create(actor, body, key, cid));
  }

  /** FEAT-SHP-03 A2: up to 100 drafts as a background job; 202 with the job (D9). */
  @UseGuards(ShopLifecycleGuard)
  @Post('bulk-create-jobs')
  @ThrottleBucket('bulk')
  @RequirePermissions(SHIPMENT_DRAFT_PERMISSION)
  async startBulkJob(
    @Req() req: ShopRequest,
    @Res() res: ServerResponse,
    @Body() body: unknown,
    @Headers('idempotency-key') key: unknown
  ) {
    const actor = await this.shopActor(req);
    const cid = correlationOf(req, res);
    sendJson(res, 202, await this.jobs.start(actor, body, key, cid));
  }

  /** FEAT-SHP-03 A2: a job's progress and stored per-row report, for its creator only (D11). */
  @Get('bulk-create-jobs/:id')
  @RequirePermissions(SHIPMENT_DRAFT_PERMISSION)
  async bulkJob(@Req() req: ShopRequest, @Res() res: ServerResponse, @Param('id') id: string) {
    const actor = await this.shopActor(req);
    const cid = correlationOf(req, res);
    sendJson(res, 200, await this.jobs.get(actor, id, cid));
  }

  @UseGuards(ShopLifecycleGuard)
  @Post(':id/create')
  @RequirePermissions(SHIPMENT_DRAFT_PERMISSION)
  async create(
    @Req() req: ShopRequest,
    @Res() res: ServerResponse,
    @Param('id') id: string,
    @Body() body: unknown,
    @Headers('idempotency-key') key: unknown
  ) {
    const actor = await this.shopActor(req);
    const cid = correlationOf(req, res);
    sendJson(res, 200, await this.commands.create(actor, id, body, key, cid));
  }

  /** FEAT-SHP-02 D12: a person settles a command that waits for manual reconciliation. */
  @Post(':id/create/reconcile')
  @RequirePermissions(SHIPMENT_DRAFT_PERMISSION)
  async settle(
    @Req() req: ShopRequest,
    @Res() res: ServerResponse,
    @Param('id') id: string,
    @Body() body: unknown
  ) {
    const actor = await this.shopActor(req);
    const cid = correlationOf(req, res);
    sendJson(res, 200, await this.manual.settle(actor, id, body, cid));
  }

  private async shopActor(req: ShopRequest) {
    const actor = req.actorContext ?? (await this.rbac.resolveActorFromSession(req));
    if (!req.merchantId || actor.merchantId !== req.merchantId || actor.role === 'PLATFORM_ADMIN')
      throw new CanonicalApiException(403, 'FORBIDDEN', 'Cần phiên làm việc của cửa hàng');
    return actor;
  }
}

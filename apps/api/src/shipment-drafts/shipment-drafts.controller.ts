import {
  Body,
  Controller,
  Get,
  Headers,
  Inject,
  Param,
  Patch,
  Post,
  Query,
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
import { SHIPMENT_DRAFT_PERMISSION } from './shipment-draft-access';
import { recordedBodyProblem } from './shipment-draft-body-parser';
import { ShipmentDraftErrorFilter } from './shipment-draft-error.filter';
import { ShipmentDraftHistoryService, type HistoryQuery } from './shipment-draft-history.service';
import type { DraftListQuery } from './shipment-draft-lifecycle';
import { ShipmentDraftLifecycleService } from './shipment-draft-lifecycle.service';
import { correlationOf, sendJson } from './shipment-draft-http';
import { ShipmentDraftsService } from './shipment-drafts.service';
import { ShopLifecycleGuard } from '../shop-lifecycle/shop-lifecycle.guard';

type ShopRequest = IncomingMessage & {
  userId?: string;
  merchantId?: string;
  sessionId?: string;
  correlationId?: string;
  actorContext?: ActorContext;
};

/** FEAT-SHP-01 shipment drafts. Every route needs a shop session and shipment:create_update (D7). */
@Controller('api/v1/shipment-drafts')
@UseGuards(RbacSeedGuard, SessionGuard, PermissionsGuard)
@UseFilters(ShipmentDraftErrorFilter)
export class ShipmentDraftsController {
  constructor(
    @Inject(RbacService) private readonly rbac: RbacService,
    @Inject(ShipmentDraftsService) private readonly drafts: ShipmentDraftsService,
    @Inject(ShipmentDraftHistoryService) private readonly history: ShipmentDraftHistoryService,
    @Inject(ShipmentDraftLifecycleService) private readonly lifecycle: ShipmentDraftLifecycleService
  ) {}

  private async shopActor(req: ShopRequest): Promise<ActorContext> {
    const actor = req.actorContext ?? (await this.rbac.resolveActorFromSession(req));
    if (!req.merchantId || actor.merchantId !== req.merchantId || actor.role === 'PLATFORM_ADMIN')
      throw new CanonicalApiException(403, 'FORBIDDEN', 'Cần phiên làm việc của cửa hàng');
    return actor;
  }

  @UseGuards(ShopLifecycleGuard)
  @Post()
  @RequirePermissions(SHIPMENT_DRAFT_PERMISSION)
  async create(
    @Req() req: ShopRequest,
    @Res() res: ServerResponse,
    @Body() body: unknown,
    @Headers('idempotency-key') key: unknown
  ) {
    const actor = await this.shopActor(req);
    const cid = correlationOf(req, res);
    sendJson(res, 201, await this.drafts.create(actor, body, key, cid));
  }

  /** The drafts of one source order, newest first, at their current versions (Slice A2b, D12). */
  @Get()
  @RequirePermissions(SHIPMENT_DRAFT_PERMISSION)
  async list(@Req() req: ShopRequest, @Res() res: ServerResponse, @Query() query: DraftListQuery) {
    const actor = await this.shopActor(req);
    sendJson(res, 200, await this.lifecycle.listForOrder(actor, query, correlationOf(req, res)));
  }

  @Get(':id')
  @RequirePermissions(SHIPMENT_DRAFT_PERMISSION)
  async detail(@Req() req: ShopRequest, @Res() res: ServerResponse, @Param('id') id: string) {
    const actor = await this.shopActor(req);
    sendJson(res, 200, await this.drafts.detail(actor, id, correlationOf(req, res)));
  }

  /** Saved versions, newest first, with author and time (Slice A2a, D11). */
  @Get(':id/versions')
  @RequirePermissions(SHIPMENT_DRAFT_PERMISSION)
  async versions(
    @Req() req: ShopRequest,
    @Res() res: ServerResponse,
    @Param('id') id: string,
    @Query() query: HistoryQuery
  ) {
    const actor = await this.shopActor(req);
    sendJson(res, 200, await this.history.versions(actor, id, query, correlationOf(req, res)));
  }

  @UseGuards(ShopLifecycleGuard)
  @Patch(':id')
  @RequirePermissions(SHIPMENT_DRAFT_PERMISSION)
  async update(
    @Req() req: ShopRequest,
    @Res() res: ServerResponse,
    @Param('id') id: string,
    @Body() body: unknown
  ) {
    const actor = await this.shopActor(req);
    const cid = correlationOf(req, res);
    sendJson(res, 200, await this.drafts.update(actor, id, body, cid));
  }

  /** DRAFT → DISCARDED; frees the order for a new draft (Slice A2b, D12). */
  @Post(':id/discard')
  @RequirePermissions(SHIPMENT_DRAFT_PERMISSION)
  async discard(
    @Req() req: ShopRequest,
    @Res() res: ServerResponse,
    @Param('id') id: string,
    @Body() body: unknown
  ) {
    const actor = await this.shopActor(req);
    // D12(a): permission first, then the body; the reader recorded a malformed one instead of answering.
    const problem = recordedBodyProblem(req);
    if (problem) throw problem;
    const cid = correlationOf(req, res);
    sendJson(res, 200, await this.lifecycle.discard(actor, id, body, cid));
  }
}

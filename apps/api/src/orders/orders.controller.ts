import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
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
import type { Response } from 'express';
import { normalizeCorrelationId } from '@shipde/config';
import { CanonicalApiException } from '../auth/auth.service';
import { ThrottleBucket } from '../throttle/throttle.policy';
import { PermissionsGuard, RbacSeedGuard, RequirePermissions } from '../rbac/rbac.guard';
import type { ActorContext } from '../rbac/rbac.dto';
import { RbacService } from '../rbac/rbac.service';
import { SessionGuard } from '../session/session.guard';
import { historyQuery } from './ingest-history';
import { OrderErrorFilter } from './order-error.filter';
import { orderListQuery } from './order-list-input';
import { ORDER_CREATE, ORDER_VIEW } from './order-scope';
import { OrdersCreateService } from './orders.create.service';
import { OrdersEditService } from './orders.edit.service';
import { OrdersListService } from './orders.list.service';
import { OrdersIngestHistoryService } from './orders.ingest-history.service';
import { OrdersIngestService } from './orders.ingest.service';
import { OrdersReadService } from './orders.read.service';
import { OrdersValidateService } from './orders.validate.service';
import { ShopLifecycleGuard } from '../shop-lifecycle/shop-lifecycle.guard';

/** Sent with res.end and no-store, so no ETag (and no 304) is ever produced. */
function noStore(res: Response, body: unknown) {
  res
    .status(200)
    .setHeader('Cache-Control', 'private, no-store')
    .setHeader('Content-Type', 'application/json; charset=utf-8')
    .end(JSON.stringify(body));
}

type ShopRequest = {
  userId?: string;
  merchantId?: string;
  sessionId?: string;
  correlationId?: string;
  actorContext?: ActorContext;
};

/** FEAT-SRC-01 manual source orders, FEAT-SRC-02 ingestion and FEAT-SRC-03 validation. Every route needs a shop session; create and read differ in permission. */
@Controller('api/v1/orders')
@UseGuards(RbacSeedGuard, SessionGuard, PermissionsGuard)
@UseFilters(OrderErrorFilter)
export class OrdersController {
  constructor(
    @Inject(RbacService) private readonly rbac: RbacService,
    @Inject(OrdersCreateService) private readonly creation: OrdersCreateService,
    @Inject(OrdersReadService) private readonly reads: OrdersReadService,
    @Inject(OrdersListService) private readonly lists: OrdersListService,
    @Inject(OrdersValidateService) private readonly validation: OrdersValidateService,
    @Inject(OrdersIngestService) private readonly ingestion: OrdersIngestService,
    @Inject(OrdersEditService) private readonly edits: OrdersEditService,
    @Inject(OrdersIngestHistoryService) private readonly history: OrdersIngestHistoryService
  ) {}

  private async shopActor(req: ShopRequest): Promise<ActorContext> {
    const actor = req.actorContext ?? (await this.rbac.resolveActorFromSession(req));
    if (!req.merchantId || actor.merchantId !== req.merchantId || actor.role === 'PLATFORM_ADMIN')
      throw new CanonicalApiException(403, 'FORBIDDEN', 'Cần phiên làm việc của cửa hàng');
    return actor;
  }

  @UseGuards(ShopLifecycleGuard)
  @Post()
  @RequirePermissions(ORDER_CREATE)
  async create(
    @Req() req: ShopRequest,
    @Body() body: unknown,
    @Headers('idempotency-key') key: unknown
  ) {
    const actor = await this.shopActor(req);
    return this.creation.create(actor, body, key, normalizeCorrelationId(req.correlationId));
  }

  /** FEAT-SRC-01 A2. Sent with res.end and no-store, so no ETag (and no 304) is ever produced. */
  @Get()
  @ThrottleBucket('list')
  @RequirePermissions(ORDER_VIEW)
  async list(@Req() req: ShopRequest, @Query() raw: Record<string, unknown>, @Res() res: Response) {
    const query = orderListQuery(raw);
    const actor = await this.shopActor(req);
    const page = await this.lists.list(actor, query, normalizeCorrelationId(req.correlationId));
    res
      .status(200)
      .setHeader('Cache-Control', 'private, no-store')
      .setHeader('Content-Type', 'application/json; charset=utf-8')
      .end(JSON.stringify(page));
  }

  /** FEAT-SRC-03: checks an order body without saving it. Same permission as create. */
  @Post('validate')
  @HttpCode(200)
  @RequirePermissions(ORDER_CREATE)
  async validate(@Req() req: ShopRequest, @Body() body: unknown) {
    const actor = await this.shopActor(req);
    return this.validation.validate(actor, body, normalizeCorrelationId(req.correlationId));
  }

  /** FEAT-SRC-02: a batch of OMS/POS orders, each idempotent by its external id; 200 with per-row outcomes. */
  @UseGuards(ShopLifecycleGuard)
  @Post('ingestions')
  @ThrottleBucket('bulk')
  @HttpCode(200)
  @RequirePermissions(ORDER_CREATE)
  async ingest(@Req() req: ShopRequest, @Body() body: unknown) {
    const actor = await this.shopActor(req);
    return this.ingestion.ingest(actor, body, normalizeCorrelationId(req.correlationId));
  }

  /** FEAT-SRC-02 A3: the order rows of a stored source file, with file, checksum and row lineage. */
  @UseGuards(ShopLifecycleGuard)
  @Post('ingestions/files')
  @ThrottleBucket('bulk')
  @HttpCode(200)
  @RequirePermissions(ORDER_CREATE)
  async ingestFile(@Req() req: ShopRequest, @Body() body: unknown) {
    const actor = await this.shopActor(req);
    return this.ingestion.ingestFile(actor, body, normalizeCorrelationId(req.correlationId));
  }

  /** FEAT-SRC-02 B3: stored batches, newest first (D27, D28). Declared before `:id`, which would match. */
  @Get('ingestions')
  @RequirePermissions(ORDER_VIEW)
  async ingestions(
    @Req() req: ShopRequest,
    @Query() raw: Record<string, unknown>,
    @Res() res: Response
  ) {
    const query = historyQuery(raw);
    const actor = await this.shopActor(req);
    noStore(res, await this.history.list(actor, query, normalizeCorrelationId(req.correlationId)));
  }

  /** FEAT-SRC-02 B3: one stored batch with every row's outcome. */
  @Get('ingestions/:batchId')
  @RequirePermissions(ORDER_VIEW)
  async ingestionBatch(
    @Req() req: ShopRequest,
    @Param('batchId') id: string,
    @Res() res: Response
  ) {
    const actor = await this.shopActor(req);
    noStore(res, await this.history.detail(actor, id, normalizeCorrelationId(req.correlationId)));
  }

  @Get(':id')
  @RequirePermissions(ORDER_VIEW)
  async detail(@Req() req: ShopRequest, @Param('id') id: string) {
    const actor = await this.shopActor(req);
    return this.reads.detail(actor, id, normalizeCorrelationId(req.correlationId));
  }

  /** FEAT-SRC-01 A3: replaces a manual order before shipment when `version` is still current. */
  @UseGuards(ShopLifecycleGuard)
  @Patch(':id')
  @RequirePermissions(ORDER_CREATE)
  async edit(@Req() req: ShopRequest, @Param('id') id: string, @Body() body: unknown) {
    const actor = await this.shopActor(req);
    return this.edits.edit(actor, id, body, normalizeCorrelationId(req.correlationId));
  }
}

import { ThrottleBucket } from '../throttle/throttle.policy';
import {
  Body,
  Controller,
  Get,
  Headers,
  Inject,
  Param,
  Post,
  Query,
  Req,
  Res,
  UseFilters,
  UseGuards,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { normalizeCorrelationId, type AppConfig } from '@shipde/config';
import { CanonicalPermissionCode as Permission } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { APP_CONFIG } from '../config.token';
import { PermissionsGuard, RbacSeedGuard, RequirePermissions } from '../rbac/rbac.guard';
import { RbacService } from '../rbac/rbac.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { SessionGuard } from '../session/session.guard';
import { correlationOf, sendJson } from '../shipment-drafts/shipment-draft-http';
import { id, idempotencyKey, listInput, registerInput } from './rate-contract-input';
import { RateContractsExceptionFilter } from './rate-contracts-exception.filter';
import { RateContractsService } from './rate-contracts.service';

type ShopRequest = Request & {
  correlationId?: string;
  actorContext?: ActorContext;
  userId?: string;
  merchantId?: string;
  sessionId?: string;
};

/** FEAT-RATE-01 A1: register, list and read private carrier contract documents. */
@Controller('api/v1/rate-contract-documents')
@UseGuards(RbacSeedGuard, SessionGuard, PermissionsGuard)
@UseFilters(RateContractsExceptionFilter)
export class RateContractsController {
  constructor(
    @Inject(RateContractsService) private readonly documents: RateContractsService,
    @Inject(RbacService) private readonly rbac: RbacService,
    @Inject(APP_CONFIG) private readonly config: AppConfig
  ) {}

  private async actor(req: ShopRequest): Promise<ActorContext> {
    const actor = req.actorContext ?? (await this.rbac.resolveActorFromSession(req));
    if (!actor?.merchantId || !actor.userId)
      throw new CanonicalApiException(403, 'FORBIDDEN', 'Cần phiên làm việc của cửa hàng');
    return actor;
  }

  @Get()
  @RequirePermissions(Permission.RECONCILIATION_VIEW_CONTRACT_RATES)
  async list(
    @Req() req: ShopRequest,
    @Res() res: Response,
    @Query('page') page: unknown,
    @Query('page_size') pageSize: unknown,
    @Query('carrier_account_id') account: unknown
  ) {
    const correlation_id = correlationOf(req, res);
    const q = listInput(page, pageSize, account);
    const data = await this.documents.list(await this.actor(req), q);
    sendJson(res, 200, { data, meta: { correlation_id, page: q.page, page_size: q.page_size } });
  }

  @Get(':id')
  @RequirePermissions(Permission.RECONCILIATION_VIEW_CONTRACT_RATES)
  async get(@Req() req: ShopRequest, @Res() res: Response, @Param('id') raw: string) {
    const correlation_id = correlationOf(req, res);
    const data = await this.documents.get(await this.actor(req), id(raw, 'id'));
    sendJson(res, 200, { data, meta: { correlation_id } });
  }

  // D8: a first registration returns 201; a replay of the same key and body returns 200.
  @Post()
  @ThrottleBucket('finance-write')
  @RequirePermissions(Permission.RECONCILIATION_AUTHOR_RATE_POLICY)
  async register(
    @Req() req: ShopRequest,
    @Res() res: Response,
    @Body() body: unknown,
    @Headers('idempotency-key') key: unknown
  ) {
    const correlation_id = req.correlationId || normalizeCorrelationId();
    const k = idempotencyKey(key);
    const input = registerInput(body, this.config.MAX_ATTACHMENT_SIZE_BYTES);
    const out = await this.documents.register(await this.actor(req), input, k, correlation_id);
    res.status(out.replayed ? 200 : 201).json({ data: out.data, meta: { correlation_id } });
  }
}

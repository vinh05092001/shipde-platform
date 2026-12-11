import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Inject,
  Param,
  Post,
  Put,
  Query,
  Req,
  Res,
  UseFilters,
  UseGuards,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { normalizeCorrelationId } from '@shipde/config';
import { CanonicalApiException } from '../auth/auth.service';
import { PermissionsGuard, RbacSeedGuard, RequirePermissions } from '../rbac/rbac.guard';
import { RbacService } from '../rbac/rbac.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { SessionGuard } from '../session/session.guard';
import { pageInput } from './carrier-account-input';
import { CONNECT_PERMISSION } from './carrier-account-scope';
import { CarrierAccountsExceptionFilter } from './carrier-accounts-exception.filter';
import { CarrierAccountsService } from './carrier-accounts.service';
import { CarrierStationsService, STATION_READ } from '../ghn/carrier-stations.service';

import { CarrierProfileService, GRANT_PROFILE } from './carrier-profile.service';
import { ShopLifecycleGuard } from '../shop-lifecycle/shop-lifecycle.guard';

type ShopRequest = Request & {
  correlationId?: string;
  actorContext?: ActorContext;
  userId?: string;
  merchantId?: string;
  sessionId?: string;
};

/** FEAT-CAR-02: listCarrierAccounts and connectCarrierAccount. */
@Controller('api/v1/carrier-accounts')
@UseGuards(RbacSeedGuard, SessionGuard)
@UseFilters(CarrierAccountsExceptionFilter)
export class CarrierAccountsController {
  constructor(
    @Inject(CarrierAccountsService) private readonly accounts: CarrierAccountsService,
    @Inject(CarrierStationsService) private readonly stations: CarrierStationsService,
    @Inject(CarrierProfileService) private readonly profiles: CarrierProfileService,
    @Inject(RbacService) private readonly rbac: RbacService
  ) {}

  private async actor(req: ShopRequest): Promise<ActorContext> {
    const actor = req.actorContext ?? (await this.rbac.resolveActorFromSession(req));
    if (!actor?.merchantId) {
      throw new CanonicalApiException(403, 'FORBIDDEN', 'Cần phiên làm việc của cửa hàng');
    }
    return actor;
  }

  // D2: the guard checks the connect permission; the service re-reads grants and filters rows.
  @Get()
  @UseGuards(PermissionsGuard)
  @RequirePermissions(CONNECT_PERMISSION)
  async list(
    @Req() req: ShopRequest,
    @Query('page') page: unknown,
    @Query('page_size') pageSize: unknown,
    @Res() res: Response
  ) {
    const correlation_id = req.correlationId || normalizeCorrelationId();
    const paging = pageInput(page, pageSize);
    const data = await this.accounts.list(await this.actor(req), paging, correlation_id);
    // Written directly so Express adds no ETag: a 304 is never reachable for this private list.
    res
      .status(200)
      .setHeader('Content-Type', 'application/json; charset=utf-8')
      .setHeader('Cache-Control', 'private, no-store')
      .end(JSON.stringify({ data, meta: { correlation_id, ...paging } }));
  }

  /**
   * Account picker (FEAT-RBAC-01 follow-up 2026-12-09). The service checks the live picker audience
   * (ACCOUNT_OPTION_PERMISSIONS) and the caller's account scope on one snapshot; denials are 403.
   */
  @Get('options')
  async options(
    @Req() req: ShopRequest,
    @Query('page') page: unknown,
    @Query('page_size') pageSize: unknown,
    @Res() res: Response
  ) {
    const correlation_id = req.correlationId || normalizeCorrelationId();
    const paging = pageInput(page, pageSize);
    const data = await this.accounts.options(await this.actor(req), paging, correlation_id);
    res
      .status(200)
      .setHeader('Content-Type', 'application/json; charset=utf-8')
      .setHeader('Cache-Control', 'private, no-store')
      .end(JSON.stringify({ data, meta: { correlation_id, ...paging } }));
  }

  @Get(':id/stations')
  @UseGuards(PermissionsGuard)
  @RequirePermissions(STATION_READ)
  async listStations(
    @Param('id') id: string,
    @Query('district_id') district: unknown,
    @Query('ward_code') ward: unknown,
    @Req() req: ShopRequest,
    @Res() res: Response
  ) {
    const result = await this.stations.list(await this.actor(req), id, district, ward);
    res
      .status(200)
      .setHeader('Content-Type', 'application/json; charset=utf-8')
      .setHeader('Cache-Control', 'private, no-store')
      .end(JSON.stringify(result));
  }

  @Put(':id/permission-profile')
  @UseGuards(PermissionsGuard)
  @RequirePermissions(GRANT_PROFILE)
  async setProfile(@Param('id') id: string, @Body() body: unknown, @Req() req: ShopRequest) {
    const correlation_id = req.correlationId || normalizeCorrelationId();
    const data = await this.profiles.set(await this.actor(req), id, body, correlation_id);
    return { data, meta: { correlation_id } };
  }

  // The connect permission is checked live under the tenant lock so denials are audited.
  @UseGuards(ShopLifecycleGuard)
  @Post()
  @HttpCode(202)
  async connect(
    @Body() body: unknown,
    @Headers('idempotency-key') key: string | undefined,
    @Req() req: ShopRequest
  ) {
    const correlation_id = req.correlationId || normalizeCorrelationId();
    const data = await this.accounts.connect(await this.actor(req), body, key, correlation_id);
    return { data, meta: { correlation_id } };
  }
}

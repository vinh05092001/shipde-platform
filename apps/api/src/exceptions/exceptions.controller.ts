import {
  Controller,
  Get,
  Inject,
  Param,
  Query,
  Req,
  Res,
  UseFilters,
  UseGuards,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import type {
  ExceptionDetailResponse,
  ExceptionAssigneesResponse,
  ExceptionSummaryResponse,
  ExceptionWorkboxResponse,
} from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { PermissionsGuard, RbacSeedGuard, RequirePermissions } from '../rbac/rbac.guard';
import type { ActorContext } from '../rbac/rbac.dto';
import { SessionGuard } from '../session/session.guard';
import { correlationOf, sendJson } from '../shipment-drafts/shipment-draft-http';
import { noQuery, summaryQuery, workboxQuery } from './exceptions-input';
import { ExceptionsErrorFilter } from './exceptions.filter';
import { ExceptionsService, TRACK_PERMISSION } from './exceptions.service';

type ShopRequest = Request & { correlationId?: string; actorContext?: ActorContext };

function shopActor(req: ShopRequest) {
  const actor = req.actorContext;
  if (!actor?.merchantId || !actor.userId)
    throw new CanonicalApiException(403, 'FORBIDDEN', 'Cần phiên làm việc của cửa hàng');
  return actor;
}

@Controller('api/v1/exceptions')
@UseGuards(RbacSeedGuard, SessionGuard, PermissionsGuard)
@UseFilters(ExceptionsErrorFilter)
export class ExceptionsController {
  constructor(@Inject(ExceptionsService) private readonly exceptions: ExceptionsService) {}

  /** The guard checks the permission; the service re-reads session, grants and scope (D5). */
  @Get()
  @RequirePermissions(TRACK_PERMISSION)
  async list(
    @Req() req: ShopRequest,
    @Res() res: Response,
    @Query() query: Record<string, unknown>
  ): Promise<void> {
    const actor = shopActor(req);
    const correlation_id = correlationOf(req, res);
    const q = workboxQuery(query);
    const { items, case_versions, evaluated_at, assignee_names } = await this.exceptions.list(
      actor,
      q,
      correlation_id
    );
    const body: ExceptionWorkboxResponse = {
      data: items,
      meta: {
        correlation_id,
        page: q.page,
        page_size: q.page_size,
        evaluated_at,
        case_versions,
        assignee_names,
      },
    };
    sendJson(res, 200, body);
  }

  /** D22: tab, due-state, unassigned and open-COD counts; declared before :id so it is not an id. */
  @Get('summary')
  @RequirePermissions(TRACK_PERMISSION)
  async summary(
    @Req() req: ShopRequest,
    @Res() res: Response,
    @Query() query: Record<string, unknown>
  ): Promise<void> {
    const actor = shopActor(req);
    const correlation_id = correlationOf(req, res);
    const { evaluated_at, ...data } = await this.exceptions.summary(
      actor,
      summaryQuery(query),
      correlation_id
    );
    const body: ExceptionSummaryResponse = { data, meta: { correlation_id, evaluated_at } };
    sendJson(res, 200, body);
  }

  /** D27: display names of the shop's possible case owners; declared before :id. */
  @Get('assignees')
  @RequirePermissions(TRACK_PERMISSION)
  async assignees(
    @Req() req: ShopRequest,
    @Res() res: Response,
    @Query() query: Record<string, unknown>
  ): Promise<void> {
    const actor = shopActor(req);
    const correlation_id = correlationOf(req, res);
    noQuery(query);
    const data = await this.exceptions.assignees(actor, correlation_id);
    const body: ExceptionAssigneesResponse = { data, meta: { correlation_id } };
    sendJson(res, 200, body);
  }

  @Get(':id')
  @RequirePermissions(TRACK_PERMISSION)
  async get(@Req() req: ShopRequest, @Res() res: Response, @Param('id') id: string) {
    const actor = shopActor(req);
    const correlation_id = correlationOf(req, res);
    const { item, version, evaluated_at } = await this.exceptions.get(actor, id, correlation_id);
    const body: ExceptionDetailResponse = {
      data: item,
      meta: { correlation_id, evaluated_at, version },
    };
    sendJson(res, 200, body);
  }
}

import { Controller, Get, Inject, Query, Req, Res, UseFilters, UseGuards } from '@nestjs/common';
import type { Request, Response } from 'express';
import { normalizeCorrelationId } from '@shipde/config';
import type { ExceptionWorkboxResponse } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { PermissionsGuard, RbacSeedGuard, RequirePermissions } from '../rbac/rbac.guard';
import type { ActorContext } from '../rbac/rbac.dto';
import { SessionGuard } from '../session/session.guard';
import { workboxQuery } from './exceptions-input';
import { ExceptionsErrorFilter } from './exceptions.filter';
import { ExceptionsService, TRACK_PERMISSION } from './exceptions.service';

type ShopRequest = Request & { correlationId?: string; actorContext?: ActorContext };

/** FEAT-EXC-02 A1: listExceptionWorkbox. */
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
    const actor = req.actorContext;
    if (!actor?.merchantId || !actor.userId) {
      throw new CanonicalApiException(403, 'FORBIDDEN', 'Cần phiên làm việc của cửa hàng');
    }
    const correlation_id = req.correlationId || normalizeCorrelationId();
    const q = workboxQuery(query);
    const { items, case_versions, evaluated_at } = await this.exceptions.list(
      actor,
      q,
      correlation_id
    );
    const body: ExceptionWorkboxResponse = {
      data: items,
      meta: { correlation_id, page: q.page, page_size: q.page_size, evaluated_at, case_versions },
    };
    // Written with res.end so Express adds no ETag: a cached 304 could show a stale workbox.
    res
      .status(200)
      .setHeader('Cache-Control', 'private, no-store')
      .setHeader('Content-Type', 'application/json; charset=utf-8')
      .end(JSON.stringify(body));
  }
}

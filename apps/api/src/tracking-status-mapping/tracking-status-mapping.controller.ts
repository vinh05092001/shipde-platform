import { Controller, Get, Inject, Query, Req, Res, UseFilters, UseGuards } from '@nestjs/common';
import type { Response } from 'express';
import { normalizeCorrelationId } from '@shipde/config';
import type { TrackingStatusResolutionResponse } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { PermissionsGuard, RbacSeedGuard, RequirePermissions } from '../rbac/rbac.guard';
import { SessionGuard } from '../session/session.guard';
import { parseStatusResolveQuery } from './resolve-query';
import { TrackingStatusMappingFilter } from './tracking-status-mapping.filter';
import {
  TRACKING_STATUS_RESOLVE_PERMISSION,
  TrackingStatusMappingService,
} from './tracking-status-mapping.service';

type ShopRequest = {
  merchantId?: string | null;
  correlationId?: string;
  actorContext?: ActorContext;
};

@Controller('api/v1/tracking/status-mappings')
@UseGuards(RbacSeedGuard, SessionGuard, PermissionsGuard)
@UseFilters(TrackingStatusMappingFilter)
@RequirePermissions(TRACKING_STATUS_RESOLVE_PERMISSION)
export class TrackingStatusMappingController {
  constructor(
    @Inject(TrackingStatusMappingService) private readonly mappings: TrackingStatusMappingService
  ) {}

  /** Read-only: resolves one raw carrier status at an instant and persists nothing. */
  @Get('resolve')
  async resolve(
    @Req() req: ShopRequest,
    @Res() res: Response,
    @Query() raw: Record<string, unknown>
  ): Promise<void> {
    const actor = req.actorContext;
    // An empty tenant scope denies: a session without a shop never reaches the read.
    if (!req.merchantId || !actor?.userId) {
      throw new CanonicalApiException(403, 'FORBIDDEN', 'Yêu cầu phiên làm việc của cửa hàng');
    }
    const parsed = parseStatusResolveQuery(raw, new Date());
    if (parsed.fields) {
      throw new CanonicalApiException(
        400,
        'VALIDATION_ERROR',
        'Tham số tra cứu không hợp lệ',
        false,
        undefined,
        parsed.fields
      );
    }
    // The guard's actor is re-checked against the session's shop inside the read (D6).
    const data = await this.mappings.resolve(
      { ...actor, merchantId: req.merchantId },
      parsed.query
    );
    const body: TrackingStatusResolutionResponse = {
      data,
      meta: { correlation_id: normalizeCorrelationId(req.correlationId) },
    };
    // Not cacheable (D6). end() bypasses Express send(), so no ETag is generated and a
    // conditional request (If-None-Match) can never turn this into a 304.
    res
      .status(200)
      .set('Cache-Control', 'private, no-store')
      .type('application/json')
      .end(JSON.stringify(body));
  }
}

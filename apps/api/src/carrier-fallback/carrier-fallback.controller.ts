import { Controller, Get, Header, Inject, Param, Req, UseFilters, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import type { CarrierFallbackResponse } from '@shipde/contracts';
import { normalizeCorrelationId } from '@shipde/config';
import { CanonicalApiException } from '../auth/auth.service';
import { PermissionsGuard, RbacSeedGuard, RequirePermissions } from '../rbac/rbac.guard';
import type { ActorContext } from '../rbac/rbac.dto';
import { SessionGuard } from '../session/session.guard';
import { CarrierFallbackExceptionFilter } from './carrier-fallback.filter';
import { CarrierFallbackService } from './carrier-fallback.service';

/** D1: the audience that may read carrier evidence, held by Owner, Ops/CSKH and Finance. */
export const FALLBACK_PERMISSION = 'iam:carrier_catalog:read';

type ShopRequest = Request & { correlationId?: string; actorContext?: ActorContext };

/** FEAT-CAR-09 A1: getCarrierAccountFallback. */
@Controller('api/v1/carrier-accounts')
@UseGuards(RbacSeedGuard, SessionGuard, PermissionsGuard)
@UseFilters(CarrierFallbackExceptionFilter)
export class CarrierFallbackController {
  constructor(@Inject(CarrierFallbackService) private readonly fallback: CarrierFallbackService) {}

  @Get(':id/fallback')
  @RequirePermissions(FALLBACK_PERMISSION)
  @Header('Cache-Control', 'private, no-store')
  async get(@Param('id') id: string, @Req() req: ShopRequest): Promise<CarrierFallbackResponse> {
    const actor = req.actorContext;
    if (!actor?.merchantId) {
      throw new CanonicalApiException(403, 'FORBIDDEN', 'Cần phiên làm việc của cửa hàng');
    }
    const data = await this.fallback.plan(actor, id);
    return {
      success: true,
      data,
      meta: { correlation_id: req.correlationId || normalizeCorrelationId() },
    };
  }
}

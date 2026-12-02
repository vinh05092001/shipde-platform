import { Controller, Get, Inject, Query, Req, Res, UseFilters, UseGuards } from '@nestjs/common';
import type { Response } from 'express';
import { normalizeCorrelationId } from '@shipde/config';
import type { CarrierAddressResolutionResponse } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { PermissionsGuard, RbacSeedGuard, RequirePermissions } from '../rbac/rbac.guard';
import { SessionGuard } from '../session/session.guard';
import { CarrierAddressMappingFilter } from './carrier-address-mapping.filter';
import {
  CARRIER_ADDRESS_RESOLVE_PERMISSION,
  CarrierAddressMappingService,
} from './carrier-address-mapping.service';
import { parseResolveQuery } from './resolve-query';

type ShopRequest = {
  merchantId?: string | null;
  correlationId?: string;
  actorContext?: ActorContext;
};

@Controller('api/v1/carrier-address-mappings')
@UseGuards(RbacSeedGuard, SessionGuard, PermissionsGuard)
@UseFilters(CarrierAddressMappingFilter)
@RequirePermissions(CARRIER_ADDRESS_RESOLVE_PERMISSION)
export class CarrierAddressMappingController {
  constructor(
    @Inject(CarrierAddressMappingService) private readonly mappings: CarrierAddressMappingService
  ) {}

  @Get('resolve')
  async resolve(
    @Req() req: ShopRequest,
    @Res() res: Response,
    @Query() raw: Record<string, unknown>
  ): Promise<void> {
    const actor = req.actorContext;
    if (!req.merchantId || !actor?.userId) {
      throw new CanonicalApiException(403, 'FORBIDDEN', 'Yêu cầu phiên làm việc của cửa hàng');
    }
    const parsed = parseResolveQuery(raw, new Date());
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
    const body: CarrierAddressResolutionResponse = {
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

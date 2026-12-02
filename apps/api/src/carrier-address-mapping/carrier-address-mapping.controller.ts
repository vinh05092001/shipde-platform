import { Controller, Get, Header, Inject, Query, Req, UseFilters, UseGuards } from '@nestjs/common';
import { normalizeCorrelationId } from '@shipde/config';
import type { CarrierAddressResolutionResponse } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { PermissionsGuard, RbacSeedGuard, RequirePermissions } from '../rbac/rbac.guard';
import { SessionGuard } from '../session/session.guard';
import { CarrierAddressMappingFilter } from './carrier-address-mapping.filter';
import { CarrierAddressMappingService } from './carrier-address-mapping.service';
import { parseResolveQuery } from './resolve-query';

type ShopRequest = { merchantId?: string | null; correlationId?: string };

/** Resolution feeds order creation and quoting, so the order capability gates it (D6). */
export const CARRIER_ADDRESS_RESOLVE_PERMISSION = 'order:view_create';

@Controller('api/v1/carrier-address-mappings')
@UseGuards(RbacSeedGuard, SessionGuard, PermissionsGuard)
@UseFilters(CarrierAddressMappingFilter)
@RequirePermissions(CARRIER_ADDRESS_RESOLVE_PERMISSION)
export class CarrierAddressMappingController {
  constructor(
    @Inject(CarrierAddressMappingService) private readonly mappings: CarrierAddressMappingService
  ) {}

  @Get('resolve')
  @Header('Cache-Control', 'private, no-store')
  async resolve(
    @Req() req: ShopRequest,
    @Query() raw: Record<string, unknown>
  ): Promise<CarrierAddressResolutionResponse> {
    if (!req.merchantId) {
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
    return {
      data: await this.mappings.resolve(parsed.query),
      meta: { correlation_id: normalizeCorrelationId(req.correlationId) },
    };
  }
}

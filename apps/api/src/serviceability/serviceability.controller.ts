import {
  Body,
  Controller,
  Header,
  HttpCode,
  Inject,
  Post,
  Req,
  UseFilters,
  UseGuards,
} from '@nestjs/common';
import type { Request } from 'express';
import { normalizeCorrelationId } from '@shipde/config';
import type { ServiceabilityResponse } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { PermissionsGuard, RbacSeedGuard, RequirePermissions } from '../rbac/rbac.guard';
import type { ActorContext } from '../rbac/rbac.dto';
import { RbacService } from '../rbac/rbac.service';
import { SessionGuard } from '../session/session.guard';
import { ServiceabilityExceptionFilter } from './serviceability-exception.filter';
import { parseServiceabilityInput } from './serviceability-input';
import { SERVICEABILITY_PERMISSION, ServiceabilityService } from './serviceability.service';

type ShopRequest = Request & {
  correlationId?: string;
  actorContext?: ActorContext;
  userId?: string;
  merchantId?: string;
  sessionId?: string;
};

/** FEAT-AVL-01 Slice A1: read-only eligibility check; the check itself persists nothing. */
@Controller('api/v1/shipping-options')
@UseGuards(RbacSeedGuard, SessionGuard, PermissionsGuard)
@UseFilters(ServiceabilityExceptionFilter)
@RequirePermissions(SERVICEABILITY_PERMISSION)
export class ServiceabilityController {
  constructor(
    @Inject(ServiceabilityService) private readonly serviceability: ServiceabilityService,
    @Inject(RbacService) private readonly rbac: RbacService
  ) {}

  @Post('serviceability')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  async check(@Req() req: ShopRequest, @Body() body: unknown): Promise<ServiceabilityResponse> {
    const parsed = parseServiceabilityInput(body);
    if (parsed.fields) {
      throw new CanonicalApiException(
        400,
        'VALIDATION_ERROR',
        'Thông tin kiểm tra khả năng giao không hợp lệ',
        false,
        undefined,
        parsed.fields
      );
    }
    const correlationId = normalizeCorrelationId(req.correlationId);
    const actor = req.actorContext ?? (await this.rbac.resolveActorFromSession(req));
    const data = await this.serviceability.check(actor, parsed.input, correlationId);
    return { data, meta: { correlation_id: correlationId } };
  }
}

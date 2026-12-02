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
import { normalizeCorrelationId } from '@shipde/config';
import type { AddressNormalizeResponse } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { RbacSeedGuard } from '../rbac/rbac.guard';
import { RbacService } from '../rbac/rbac.service';
import { SessionGuard } from '../session/session.guard';
import { AddressExceptionFilter } from './address-exception.filter';
import { parseAddressInput } from './address-input';
import { normalizeAddress } from './normalize';

type ShopSession = {
  merchantId: string;
  userId: string;
  sessionId: string;
  correlationId?: string;
};

/** Address entry happens while creating orders, so the order capability gates the preview. */
export const ADDRESS_PREVIEW_PERMISSION = 'order:view_create';

@Controller('api/v1/addresses')
@UseGuards(SessionGuard, RbacSeedGuard)
@UseFilters(AddressExceptionFilter)
export class AddressesController {
  constructor(@Inject(RbacService) private readonly rbac: RbacService) {}

  /** Read-only preview: matches the input against reference data and persists nothing. */
  @Post('normalize/preview')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  async preview(
    @Req() session: ShopSession,
    @Body() body: unknown
  ): Promise<AddressNormalizeResponse> {
    const actor = await this.rbac.resolveActorFromSession(session);
    if (
      !session.merchantId ||
      actor.merchantId !== session.merchantId ||
      actor.role === 'PLATFORM_ADMIN' ||
      !(await this.rbac.actorHasPermissions(actor, [ADDRESS_PREVIEW_PERMISSION]))
    ) {
      throw new CanonicalApiException(
        403,
        'FORBIDDEN_PERMISSION_REQUIRED',
        'Bạn không có quyền chuẩn hóa địa chỉ'
      );
    }
    const parsed = parseAddressInput(body);
    if (parsed.fields) {
      throw new CanonicalApiException(
        400,
        'VALIDATION_ERROR',
        'Địa chỉ hành chính không hợp lệ',
        false,
        undefined,
        parsed.fields
      );
    }
    return {
      data: normalizeAddress(parsed.input),
      meta: { correlation_id: normalizeCorrelationId(session.correlationId) },
    };
  }
}

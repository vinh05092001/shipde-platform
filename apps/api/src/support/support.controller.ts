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
  UseFilters,
  UseGuards,
} from '@nestjs/common';
import { normalizeCorrelationId } from '@shipde/config';
import { CanonicalExceptionFilter } from '../auth/canonical-exception.filter';
import { CanonicalApiException } from '../auth/auth.service';
import { RbacSeedGuard } from '../rbac/rbac.guard';
import { RbacService } from '../rbac/rbac.service';
import { SessionGuard } from '../session/session.guard';
import { SupportCreateService } from './support.create.service';
import { supportListQuery } from './support.query';
import { SupportReadService } from './support.read.service';

type ShopSession = {
  merchantId: string;
  userId: string;
  sessionId: string;
  correlationId?: string;
};

@Controller('api/v1/support/requests')
@UseGuards(SessionGuard, RbacSeedGuard)
@UseFilters(CanonicalExceptionFilter)
export class SupportController {
  constructor(
    @Inject(RbacService) private readonly rbac: RbacService,
    @Inject(SupportReadService) private readonly requests: SupportReadService,
    @Inject(SupportCreateService) private readonly creation: SupportCreateService
  ) {}

  private async reader(session: ShopSession) {
    const actor = await this.rbac.resolveActorFromSession(session);
    if (
      !session.merchantId ||
      actor.merchantId !== session.merchantId ||
      actor.role === 'PLATFORM_ADMIN' ||
      !(await this.rbac.actorHasPermissions(actor, ['support:request_read']))
    ) {
      throw new CanonicalApiException(
        403,
        'FORBIDDEN_PERMISSION_REQUIRED',
        'Bạn không có quyền xem yêu cầu hỗ trợ'
      );
    }
    return actor;
  }

  @Post()
  async create(
    @Req() session: ShopSession,
    @Body() body: unknown,
    @Headers('idempotency-key') key: unknown
  ) {
    const actor = await this.rbac.resolveActorFromSession(session);
    return this.creation.create(actor, body, key, normalizeCorrelationId(session.correlationId));
  }

  @Get()
  async list(@Req() session: ShopSession, @Query() query: Record<string, unknown>) {
    return this.requests.list(await this.reader(session), supportListQuery(query));
  }

  @Get(':id')
  async detail(@Req() session: ShopSession, @Param('id') id: string) {
    return this.requests.detail(
      await this.reader(session),
      id,
      normalizeCorrelationId(session.correlationId)
    );
  }
}

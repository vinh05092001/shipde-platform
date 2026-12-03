import {
  Body,
  Controller,
  Get,
  Inject,
  Param,
  Post,
  Query,
  Req,
  Res,
  UseFilters,
  UseGuards,
} from '@nestjs/common';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { CanonicalApiException } from '../auth/auth.service';
import { PermissionsGuard, RbacSeedGuard, RequirePermissions } from '../rbac/rbac.guard';
import type { ActorContext } from '../rbac/rbac.dto';
import { SessionGuard } from '../session/session.guard';
import { correlationOf, sendJson } from '../shipment-drafts/shipment-draft-http';
import { RateEffectiveService } from './rate-effective.service';
import { rateVersionInput } from './rate-version-input';
import { RateVersionsExceptionFilter } from './rate-versions.filter';
import {
  AUTHOR_PERMISSION,
  RateVersionsService,
  VIEW_PERMISSION,
  type RateActor,
} from './rate-versions.service';

type RateRequest = IncomingMessage & { correlationId?: string; actorContext?: ActorContext };

/**
 * FEAT-RATE-02 A1: createRateVersion and getRateVersion. Answers are written with `res.end` and
 * `Cache-Control: private, no-store`, so no ETag is produced and a 304 is unreachable (D7).
 */
@Controller('api/v1/rates/versions')
@UseGuards(RbacSeedGuard, SessionGuard, PermissionsGuard)
@UseFilters(RateVersionsExceptionFilter)
export class RateVersionsController {
  constructor(
    @Inject(RateVersionsService) private readonly rates: RateVersionsService,
    @Inject(RateEffectiveService) private readonly effective: RateEffectiveService
  ) {}

  /** The tenant comes only from the session; a session without a shop is 403 before any read. */
  private actor(req: RateRequest): RateActor {
    const actor = req.actorContext;
    if (!actor?.merchantId || !actor.userId || actor.role === 'PLATFORM_ADMIN') {
      throw new CanonicalApiException(403, 'FORBIDDEN', 'Cần phiên làm việc của cửa hàng');
    }
    return { ...actor, merchantId: actor.merchantId, userId: actor.userId };
  }

  @Post()
  @RequirePermissions(AUTHOR_PERMISSION)
  async create(@Req() req: RateRequest, @Res() res: ServerResponse, @Body() body: unknown) {
    const actor = this.actor(req);
    const correlation_id = correlationOf(req, res);
    const data = await this.rates.create(actor, rateVersionInput(body), correlation_id);
    sendJson(res, 201, { data, meta: { correlation_id } });
  }

  /**
   * FEAT-RATE-04 A1: the approved version effective on a date. Declared before `:id`, so
   * `/versions/effective` never reaches the id route.
   */
  @Get('effective')
  @RequirePermissions(VIEW_PERMISSION)
  async selectEffective(
    @Req() req: RateRequest,
    @Res() res: ServerResponse,
    @Query() query: unknown
  ) {
    const actor = this.actor(req);
    const data = await this.effective.select(actor, query);
    sendJson(res, 200, { data, meta: { correlation_id: correlationOf(req, res) } });
  }

  @Get(':id')
  @RequirePermissions(VIEW_PERMISSION)
  async get(@Req() req: RateRequest, @Res() res: ServerResponse, @Param('id') id: string) {
    const actor = this.actor(req);
    const data = await this.rates.get(actor, id);
    sendJson(res, 200, { data, meta: { correlation_id: correlationOf(req, res) } });
  }
}

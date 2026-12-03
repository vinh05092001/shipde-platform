import {
  Body,
  Controller,
  Get,
  Inject,
  Param,
  Post,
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
import { calculateRate } from './rate-calculation';
import { rateSimulationInput } from './rate-simulation-input';
import { rateVersionInput } from './rate-version-input';
import { RateVersionsExceptionFilter } from './rate-versions.filter';
import {
  AUTHOR_PERMISSION,
  RateVersionsService,
  VIEW_PERMISSION,
  type RateActor,
} from './rate-versions.service';

type RateRequest = IncomingMessage & {
  correlationId?: string;
  actorContext?: ActorContext;
  originalUrl?: string;
};

/**
 * FEAT-RATE-02 A1: createRateVersion and getRateVersion; FEAT-RATE-05 A1: simulateRateVersion.
 * Answers are written with `res.end` and `Cache-Control: private, no-store`, so no ETag is
 * produced and a 304 is unreachable (D7).
 */
@Controller('api/v1/rates/versions')
@UseGuards(RbacSeedGuard, SessionGuard, PermissionsGuard)
@UseFilters(RateVersionsExceptionFilter)
export class RateVersionsController {
  constructor(@Inject(RateVersionsService) private readonly rates: RateVersionsService) {}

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

  @Get(':id')
  @RequirePermissions(VIEW_PERMISSION)
  async get(@Req() req: RateRequest, @Res() res: ServerResponse, @Param('id') id: string) {
    const actor = this.actor(req);
    const data = await this.rates.get(actor, id);
    sendJson(res, 200, { data, meta: { correlation_id: correlationOf(req, res) } });
  }

  /**
   * FEAT-RATE-05 A1: one worked example priced on one visible version. The version is read (and
   * the caller authorized) before the query is validated; nothing is written (D1, D5).
   */
  @Get(':id/simulation')
  @RequirePermissions(VIEW_PERMISSION)
  async simulate(@Req() req: RateRequest, @Res() res: ServerResponse, @Param('id') id: string) {
    const actor = this.actor(req);
    const rate_version = await this.rates.get(actor, id);
    const input = rateSimulationInput(req.originalUrl ?? req.url ?? '');
    const data = { rate_version, input, calculation: calculateRate(rate_version, input) };
    sendJson(res, 200, { data, meta: { correlation_id: correlationOf(req, res) } });
  }
}

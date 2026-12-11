import { ThrottleBucket } from '../throttle/throttle.policy';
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
import { calculateRate } from './rate-calculation';
import { rateSimulationInput } from './rate-simulation-input';
import { rateTestExampleInput } from './rate-test-example-input';
import { RateTestExamplesService } from './rate-test-examples.service';
import { rateVersionInput } from './rate-version-input';
import { emptyReviewInput, rejectReviewInput } from './rate-version-review-input';
import { APPROVE_PERMISSION, RateVersionReviewService } from './rate-version-review.service';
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
 * FEAT-RATE-02 A1: createRateVersion and getRateVersion; FEAT-RATE-03 A1: submit, approve and
 * reject by a reviewer who is neither the author nor the submitter; FEAT-RATE-04 A1:
 * getEffectiveRateVersion; FEAT-RATE-05 A1: simulateRateVersion; FEAT-RATE-05 A2:
 * createRateTestExample and listRateTestExamples. Answers are written with `res.end` and
 * `Cache-Control: private, no-store`, so no ETag is produced and a 304 is unreachable (D7).
 */
@Controller('api/v1/rates/versions')
@UseGuards(RbacSeedGuard, SessionGuard, PermissionsGuard)
@UseFilters(RateVersionsExceptionFilter)
export class RateVersionsController {
  constructor(
    @Inject(RateVersionsService) private readonly rates: RateVersionsService,
    @Inject(RateEffectiveService) private readonly effective: RateEffectiveService,
    @Inject(RateVersionReviewService) private readonly review: RateVersionReviewService,
    @Inject(RateTestExamplesService) private readonly examples: RateTestExamplesService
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
  @ThrottleBucket('finance-write')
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

  @Post(':id/submit')
  @ThrottleBucket('finance-write')
  @RequirePermissions(AUTHOR_PERMISSION)
  async submit(
    @Req() req: RateRequest,
    @Res() res: ServerResponse,
    @Param('id') id: string,
    @Body() body: unknown
  ) {
    const actor = this.actor(req);
    const correlation_id = correlationOf(req, res);
    emptyReviewInput(body);
    const data = await this.review.submit(actor, id, correlation_id);
    sendJson(res, 200, { data, meta: { correlation_id } });
  }

  @Post(':id/approve')
  @ThrottleBucket('finance-write')
  @RequirePermissions(APPROVE_PERMISSION)
  async approve(
    @Req() req: RateRequest,
    @Res() res: ServerResponse,
    @Param('id') id: string,
    @Body() body: unknown
  ) {
    const actor = this.actor(req);
    const correlation_id = correlationOf(req, res);
    emptyReviewInput(body);
    const data = await this.review.approve(actor, id, correlation_id);
    sendJson(res, 200, { data, meta: { correlation_id } });
  }

  @Post(':id/reject')
  @ThrottleBucket('finance-write')
  @RequirePermissions(APPROVE_PERMISSION)
  async reject(
    @Req() req: RateRequest,
    @Res() res: ServerResponse,
    @Param('id') id: string,
    @Body() body: unknown
  ) {
    const actor = this.actor(req);
    const correlation_id = correlationOf(req, res);
    const { reason } = rejectReviewInput(body);
    const data = await this.review.reject(actor, id, reason, correlation_id);
    sendJson(res, 200, { data, meta: { correlation_id } });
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

  /**
   * FEAT-RATE-05 A2 (D9): a named test example on a DRAFT version. The version is authorized and
   * found (404) inside the service before the body is read, so a foreign id learns nothing.
   */
  @Post(':id/examples')
  @RequirePermissions(AUTHOR_PERMISSION)
  async addExample(
    @Req() req: RateRequest,
    @Res() res: ServerResponse,
    @Param('id') id: string,
    @Body() body: unknown
  ) {
    const actor = this.actor(req);
    const correlation_id = correlationOf(req, res);
    const data = await this.examples.create(
      actor,
      id,
      () => rateTestExampleInput(body),
      correlation_id
    );
    sendJson(res, 201, { data, meta: { correlation_id } });
  }

  /** FEAT-RATE-05 A2 (D11): every example of a visible version, re-run on its current terms. */
  @Get(':id/examples')
  @RequirePermissions(VIEW_PERMISSION)
  async listExamples(@Req() req: RateRequest, @Res() res: ServerResponse, @Param('id') id: string) {
    const actor = this.actor(req);
    const data = await this.examples.list(actor, id);
    sendJson(res, 200, { data, meta: { correlation_id: correlationOf(req, res) } });
  }
}

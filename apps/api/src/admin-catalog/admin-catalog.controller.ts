import {
  Controller,
  Get,
  Inject,
  Param,
  Patch,
  Post,
  Req,
  Res,
  UseFilters,
  UseGuards,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { normalizeCorrelationId } from '@shipde/config';
import type {
  CarrierCatalogDraftResponse,
  CarrierCatalogPublishResponse,
  CarrierCatalogRevisionListResponse,
  CarrierCatalogRowResponse,
} from '@shipde/contracts';
import { SessionGuard } from '../session/session.guard';
import { AdminCatalogExceptionFilter, sendJson } from './admin-catalog.filter';
import { AdminCatalogService, type PlatformActor, sessionInvalid } from './admin-catalog.service';
import { CatalogDraftService } from './catalog-draft.service';
import { CatalogPublishService } from './catalog-publish.service';

type OperatorRequest = Request & {
  correlationId?: string;
  userId?: string;
  sessionId?: string;
  adminCatalogBody?: string | null;
};

function operator(req: OperatorRequest): { actor: PlatformActor; correlation_id: string } {
  const correlation_id = req.correlationId || normalizeCorrelationId();
  const { userId, sessionId } = req;
  if (!userId || !sessionId) throw sessionInvalid();
  return { actor: { userId, sessionId }, correlation_id };
}

/** FEAT-ADM-01: list, prepare and publish platform catalog revisions. */
@Controller('api/v1/admin/carrier-catalog')
@UseGuards(SessionGuard)
@UseFilters(AdminCatalogExceptionFilter)
export class AdminCatalogController {
  constructor(
    @Inject(AdminCatalogService) private readonly catalog: AdminCatalogService,
    @Inject(CatalogDraftService) private readonly drafts: CatalogDraftService,
    @Inject(CatalogPublishService) private readonly publications: CatalogPublishService
  ) {}

  // D1: SessionGuard proves the session; the service re-reads it and the PLATFORM_ADMIN role.
  @Get('revisions')
  async listRevisions(@Req() req: OperatorRequest, @Res() res: Response): Promise<void> {
    const { actor, correlation_id } = operator(req);
    const { data, liveRevision, truncated } = await this.catalog.listRevisions(actor);
    const body: CarrierCatalogRevisionListResponse = {
      data,
      meta: { correlation_id, live_revision: liveRevision, truncated },
    };
    sendJson(res, 200, body);
  }

  /** A2 D8: the body text comes from the route-scoped reader and is parsed after authorization. */
  @Post('revisions')
  async createDraft(@Req() req: OperatorRequest, @Res() res: Response): Promise<void> {
    const { actor, correlation_id } = operator(req);
    const data = await this.drafts.create(actor, req.adminCatalogBody ?? null, correlation_id);
    const body: CarrierCatalogDraftResponse = { data, meta: { correlation_id } };
    sendJson(res, 201, body);
  }

  /** A2 D9: path parameters are validated by the service after authorization. */
  @Patch('revisions/:revision/:kind/:id')
  async editRow(
    @Req() req: OperatorRequest,
    @Res() res: Response,
    @Param('revision') revision: string,
    @Param('kind') kind: string,
    @Param('id') id: string
  ): Promise<void> {
    const { actor, correlation_id } = operator(req);
    const input = { revision, kind, id, body: req.adminCatalogBody ?? null };
    const data = await this.drafts.edit(actor, input, correlation_id);
    const body: CarrierCatalogRowResponse = { data, meta: { correlation_id } };
    sendJson(res, 200, body);
  }

  @Post('revisions/:revision/publish')
  async publishDraft(
    @Req() req: OperatorRequest,
    @Res() res: Response,
    @Param('revision') revision: string
  ): Promise<void> {
    const { actor, correlation_id } = operator(req);
    const data = await this.publications.publish(
      actor,
      revision,
      req.adminCatalogBody ?? null,
      correlation_id
    );
    const body: CarrierCatalogPublishResponse = { data, meta: { correlation_id } };
    sendJson(res, 200, body);
  }
}

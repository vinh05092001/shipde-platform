import {
  Controller,
  Get,
  Inject,
  Param,
  Query,
  Req,
  Res,
  UseFilters,
  UseGuards,
} from '@nestjs/common';
import { normalizeCorrelationId } from '@shipde/config';
import { CanonicalPermissionCode as Permission, type operations } from '@shipde/contracts';
import type { Request, Response } from 'express';
import { CanonicalApiException } from '../auth/auth.service';
import { CASE_PERMISSION } from '../finding-cases/case-actor';
import type { ActorContext } from '../rbac/rbac.dto';
import { PermissionsGuard, RbacSeedGuard, RequirePermissions } from '../rbac/rbac.guard';
import { SessionGuard } from '../session/session.guard';
import { extractClientIp } from '../utils/ip.util';
import { AttachmentReadService } from './attachment-read.service';
import { AttachmentsExceptionFilter } from './attachments-exception.filter';
import { writeAttachmentDownloadResponse } from './upload-result';

type FindingAttachmentRequest = Request & {
  correlationId?: string;
  merchantId?: string;
  actorContext?: ActorContext;
};

function context(req: FindingAttachmentRequest) {
  const actor = req.actorContext;
  if (
    !actor?.merchantId ||
    !actor.userId ||
    (req.merchantId && req.merchantId !== actor.merchantId)
  )
    throw new CanonicalApiException(403, 'FORBIDDEN', 'Cần phiên làm việc của cửa hàng.');
  return { actor, correlationId: req.correlationId || normalizeCorrelationId() };
}

function send(res: Response, body: unknown) {
  res
    .status(200)
    .set('Cache-Control', 'private, no-store')
    .type('application/json; charset=utf-8')
    .end(JSON.stringify(body));
}

/**
 * FEAT-COM-06 Slice A3b2: parent-scoped DISCREPANCY attachment list, metadata and download
 * under the canonical SCR-CASE-01 finding namespace (`/api/v1/findings/:finding_id/attachments`).
 */
@Controller('api/v1/findings/:finding_id/attachments')
@UseGuards(RbacSeedGuard, SessionGuard, PermissionsGuard)
@UseFilters(AttachmentsExceptionFilter)
@RequirePermissions(CASE_PERMISSION, Permission.CLAIM_VERIFY_SUBMIT)
export class FindingAttachmentsController {
  constructor(@Inject(AttachmentReadService) private readonly reads: AttachmentReadService) {}

  @Get()
  async list(
    @Req() req: FindingAttachmentRequest,
    @Res() res: Response,
    @Param('finding_id') findingId: string,
    @Query() raw: Record<string, unknown>
  ) {
    const { actor, correlationId } = context(req);
    const { data, total, page, page_size } = await this.reads.listFindingAttachments(
      actor,
      findingId,
      raw
    );
    const body: operations['listFindingAttachments']['responses'][200]['content']['application/json'] =
      { success: true, data, meta: { correlation_id: correlationId, total, page, page_size } };
    send(res, body);
  }

  @Get(':id')
  async get(
    @Req() req: FindingAttachmentRequest,
    @Res() res: Response,
    @Param('finding_id') findingId: string,
    @Param('id') id: string
  ) {
    const { actor, correlationId } = context(req);
    const data = await this.reads.getFindingAttachment(actor, findingId, id);
    const body: operations['getFindingAttachment']['responses'][200]['content']['application/json'] =
      { success: true, data, meta: { correlation_id: correlationId } };
    send(res, body);
  }

  @Get(':id/download')
  async download(
    @Req() req: FindingAttachmentRequest,
    @Res() res: Response,
    @Param('finding_id') findingId: string,
    @Param('id') id: string
  ) {
    const { actor, correlationId } = context(req);
    const download = await this.reads.downloadFindingAttachment(
      actor,
      findingId,
      id,
      extractClientIp(req),
      correlationId
    );
    writeAttachmentDownloadResponse(res, download, correlationId);
  }
}

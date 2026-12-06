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
import type { ActorContext } from '../rbac/rbac.dto';
import { PermissionsGuard, RbacSeedGuard, RequirePermissions } from '../rbac/rbac.guard';
import { SessionGuard } from '../session/session.guard';
import { extractClientIp } from '../utils/ip.util';
import { AttachmentReadService } from './attachment-read.service';
import { AttachmentsExceptionFilter } from './attachments-exception.filter';
import { writeAttachmentDownloadResponse } from './upload-result';

type StatementAttachmentRequest = Request & {
  correlationId?: string;
  merchantId?: string;
  actorContext?: ActorContext;
};

function context(req: StatementAttachmentRequest) {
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

@Controller('api/v1/carrier-statements/:statement_id/attachments')
@UseGuards(RbacSeedGuard, SessionGuard, PermissionsGuard)
@UseFilters(AttachmentsExceptionFilter)
@RequirePermissions(Permission.RECONCILIATION_IMPORT_SETTLEMENT_BANK)
export class StatementAttachmentsController {
  constructor(@Inject(AttachmentReadService) private readonly reads: AttachmentReadService) {}

  @Get()
  async list(
    @Req() req: StatementAttachmentRequest,
    @Res() res: Response,
    @Param('statement_id') statementId: string,
    @Query() raw: Record<string, unknown>
  ) {
    const { actor, correlationId } = context(req);
    const { data, total, page, page_size } = await this.reads.listStatementAttachments(
      actor,
      statementId,
      raw
    );
    const body: operations['listStatementAttachments']['responses'][200]['content']['application/json'] =
      { success: true, data, meta: { correlation_id: correlationId, total, page, page_size } };
    send(res, body);
  }

  @Get(':id')
  async get(
    @Req() req: StatementAttachmentRequest,
    @Res() res: Response,
    @Param('statement_id') statementId: string,
    @Param('id') id: string
  ) {
    const { actor, correlationId } = context(req);
    const data = await this.reads.getStatementAttachment(actor, statementId, id);
    const body: operations['getStatementAttachment']['responses'][200]['content']['application/json'] =
      { success: true, data, meta: { correlation_id: correlationId } };
    send(res, body);
  }

  @Get(':id/download')
  async download(
    @Req() req: StatementAttachmentRequest,
    @Res() res: Response,
    @Param('statement_id') statementId: string,
    @Param('id') id: string
  ) {
    const { actor, correlationId } = context(req);
    const download = await this.reads.downloadStatementAttachment(
      actor,
      statementId,
      id,
      extractClientIp(req),
      correlationId
    );
    writeAttachmentDownloadResponse(res, download, correlationId);
  }
}

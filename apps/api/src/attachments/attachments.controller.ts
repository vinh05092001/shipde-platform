import {
  Controller,
  Get,
  Param,
  Query,
  Post,
  Body,
  Req,
  Res,
  HttpStatus,
  UseGuards,
  UseFilters,
  Inject,
} from '@nestjs/common';
import { Request, Response } from 'express';
import { AttachmentsService } from './attachments.service';
import { AttachmentReadService } from './attachment-read.service';
import { attachmentListQuery } from './read-query';
import {
  UploadAttachmentDto,
  sanitizeFileName,
  validateUploadAttachmentDto,
} from './attachments.dto';
import { SessionGuard } from '../session/session.guard';
import { RbacSeedGuard, PermissionsGuard } from '../rbac/rbac.guard';
import { CanonicalExceptionFilter } from '../auth/canonical-exception.filter';
import { RbacService } from '../rbac/rbac.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { normalizeCorrelationId, AppConfig } from '@shipde/config';
import { extractClientIp } from '../utils/ip.util';
import { CanonicalApiException } from '../auth/auth.service';
import { APP_CONFIG } from '../config.token';

type UploadRequest = Request &
  Parameters<RbacService['resolveActorFromSession']>[0] & {
    actorContext?: ActorContext;
    correlationId?: string;
  };

@Controller(['api/v1/attachments', 'attachments'])
@UseGuards(RbacSeedGuard, SessionGuard, PermissionsGuard)
@UseFilters(CanonicalExceptionFilter)
export class AttachmentsController {
  constructor(
    @Inject(AttachmentsService) private readonly attachmentsService: AttachmentsService,
    @Inject(AttachmentReadService) private readonly reads: AttachmentReadService,
    @Inject(RbacService) private readonly rbacService: RbacService,
    @Inject(APP_CONFIG) private readonly config: AppConfig
  ) {}

  @Post('upload')
  async uploadAttachment(
    @Req() req: UploadRequest,
    @Res() res: Response,
    @Body() body: UploadAttachmentDto
  ): Promise<Response> {
    const correlationId = req.correlationId || normalizeCorrelationId();
    const actor: ActorContext =
      req.actorContext ?? (await this.rbacService.resolveActorFromSession(req));
    const ipAddress = extractClientIp(req);

    const validation = validateUploadAttachmentDto(body, this.config.MAX_ATTACHMENT_SIZE_BYTES);
    if (!validation.valid || !validation.buffer) {
      throw new CanonicalApiException(
        HttpStatus.BAD_REQUEST,
        validation.errorCode || 'VALIDATION_ERROR',
        validation.message || 'Dữ liệu tệp đính kèm không hợp lệ.',
        false,
        undefined,
        validation.fields
      );
    }

    const attachment = await this.attachmentsService.uploadAttachment(
      actor,
      body,
      validation.buffer,
      ipAddress,
      correlationId,
      req.get('Idempotency-Key')
    );

    return res.status(HttpStatus.CREATED).json({
      success: true,
      data: attachment,
      meta: { correlation_id: correlationId },
    });
  }

  private async context(req: UploadRequest) {
    return {
      correlationId: req.correlationId || normalizeCorrelationId(),
      actor: req.actorContext ?? (await this.rbacService.resolveActorFromSession(req)),
    };
  }

  @Get()
  async listAttachments(
    @Req() req: UploadRequest,
    @Res() res: Response,
    @Query() raw: Record<string, unknown>
  ): Promise<Response> {
    const query = attachmentListQuery(raw);
    const { actor, correlationId } = await this.context(req);
    const { data, total } = await this.reads.list(actor, query);
    return res.status(HttpStatus.OK).json({
      success: true,
      data,
      meta: { correlation_id: correlationId, total, page: query.page, page_size: query.page_size },
    });
  }

  @Get(':id')
  async getAttachment(
    @Req() req: UploadRequest,
    @Res() res: Response,
    @Param('id') id: string
  ): Promise<Response> {
    const { actor, correlationId } = await this.context(req);
    const data = await this.reads.get(actor, id);
    return res
      .status(HttpStatus.OK)
      .json({ success: true, data, meta: { correlation_id: correlationId } });
  }

  @Get(':id/download')
  async downloadAttachment(
    @Req() req: UploadRequest,
    @Res() res: Response,
    @Param('id') id: string
  ): Promise<void> {
    const { actor, correlationId } = await this.context(req);
    const { attachment, bytes } = await this.reads.download(
      actor,
      id,
      extractClientIp(req),
      correlationId
    );
    res.set({
      'Content-Type': attachment.mime_type,
      'Content-Length': String(bytes.length),
      'Content-Disposition': `attachment; filename="${sanitizeFileName(attachment.file_name)}"`,
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; sandbox",
      'X-Checksum-Sha256': attachment.checksum_sha256,
      'x-correlation-id': correlationId,
    });
    res.status(HttpStatus.OK).end(bytes);
  }
}

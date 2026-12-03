import {
  Controller,
  Post,
  Body,
  Req,
  Res,
  HttpStatus,
  UseGuards,
  UseFilters,
  Inject,
} from '@nestjs/common';
import { Request, type Response } from 'express';
import { AttachmentsService } from './attachments.service';
import { type UploadAttachmentDto, validateUploadAttachmentDto } from './attachments.dto';
import { SessionGuard } from '../session/session.guard';
import { RbacSeedGuard, PermissionsGuard } from '../rbac/rbac.guard';
import { CanonicalExceptionFilter } from '../auth/canonical-exception.filter';
import { RbacService } from '../rbac/rbac.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { normalizeCorrelationId, type AppConfig } from '@shipde/config';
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
}

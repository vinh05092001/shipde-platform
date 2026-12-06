import {
  Controller,
  Delete,
  Get,
  HttpStatus,
  Inject,
  Param,
  Query,
  Req,
  Res,
  UseFilters,
  UseGuards,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { normalizeCorrelationId } from '@shipde/config';
import type { operations } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { PermissionsGuard, RbacSeedGuard } from '../rbac/rbac.guard';
import { RbacService } from '../rbac/rbac.service';
import { SessionGuard } from '../session/session.guard';
import { extractClientIp } from '../utils/ip.util';
import { AttachmentDeleteService } from './attachment-delete.service';
import { AttachmentReadService } from './attachment-read.service';
import { AttachmentsExceptionFilter } from './attachments-exception.filter';
import { readDeleteConfirmation } from './delete-confirmation';
import { writeAttachmentDownloadResponse } from './upload-result';

type ClaimAttachmentRequest = Request &
  Parameters<RbacService['resolveActorFromSession']>[0] & {
    merchantId?: string;
    actorContext?: ActorContext;
    correlationId?: string;
  };

/**
 * FEAT-COM-06: parent-scoped CLAIM attachment reads and confirmed deletion.
 * Keeps legacy `/api/v1/attachments` RETURN routes and CLM-02 `/claims/:id/evidence` untouched.
 */
@Controller('api/v1/claims')
@UseGuards(RbacSeedGuard, SessionGuard, PermissionsGuard)
@UseFilters(AttachmentsExceptionFilter)
export class ClaimAttachmentsController {
  constructor(
    @Inject(AttachmentReadService) private readonly reads: AttachmentReadService,
    @Inject(AttachmentDeleteService) private readonly deletes: AttachmentDeleteService,
    @Inject(RbacService) private readonly rbacService: RbacService
  ) {}

  private async context(req: ClaimAttachmentRequest) {
    const correlationId = req.correlationId || normalizeCorrelationId();
    const actor = req.actorContext ?? (await this.rbacService.resolveActorFromSession(req));
    if (
      !actor?.merchantId ||
      !actor.userId ||
      (req.merchantId && actor.merchantId !== req.merchantId)
    ) {
      throw new CanonicalApiException(
        HttpStatus.FORBIDDEN,
        'FORBIDDEN',
        'Cần phiên làm việc của cửa hàng.'
      );
    }
    return { actor, correlationId };
  }

  @Get(':claim_id/attachments')
  async listClaimAttachments(
    @Req() req: ClaimAttachmentRequest,
    @Res() res: Response,
    @Param('claim_id') claimId: string,
    @Query() raw: Record<string, unknown>
  ): Promise<void> {
    const { actor, correlationId } = await this.context(req);
    const { data, total, page, page_size } = await this.reads.listClaimAttachments(
      actor,
      claimId,
      raw
    );
    const body: operations['listClaimAttachments']['responses'][200]['content']['application/json'] =
      {
        success: true,
        data,
        meta: { correlation_id: correlationId, total, page, page_size },
      };
    res
      .status(HttpStatus.OK)
      .set('Cache-Control', 'private, no-store')
      .type('application/json; charset=utf-8')
      .end(JSON.stringify(body));
  }

  @Get(':claim_id/attachments/:id')
  async getClaimAttachment(
    @Req() req: ClaimAttachmentRequest,
    @Res() res: Response,
    @Param('claim_id') claimId: string,
    @Param('id') id: string
  ): Promise<void> {
    const { actor, correlationId } = await this.context(req);
    const data = await this.reads.getClaimAttachment(actor, claimId, id);
    const body: operations['getClaimAttachment']['responses'][200]['content']['application/json'] =
      {
        success: true,
        data,
        meta: { correlation_id: correlationId },
      };
    res
      .status(HttpStatus.OK)
      .set('Cache-Control', 'private, no-store')
      .type('application/json; charset=utf-8')
      .end(JSON.stringify(body));
  }

  @Delete(':claim_id/attachments/:id')
  async deleteClaimAttachment(
    @Req() req: ClaimAttachmentRequest,
    @Res() res: Response,
    @Param('claim_id') claimId: string,
    @Param('id') id: string
  ): Promise<void> {
    const { actor, correlationId } = await this.context(req);
    const data = await this.deletes.removeClaim(
      actor,
      claimId,
      id,
      await readDeleteConfirmation(req),
      extractClientIp(req),
      correlationId
    );
    const body: operations['deleteClaimAttachment']['responses'][200]['content']['application/json'] =
      { success: true, data, meta: { correlation_id: correlationId } };
    res
      .status(HttpStatus.OK)
      .set('Cache-Control', 'private, no-store')
      .type('application/json; charset=utf-8')
      .end(JSON.stringify(body));
  }

  @Get(':claim_id/attachments/:id/download')
  async downloadClaimAttachment(
    @Req() req: ClaimAttachmentRequest,
    @Res() res: Response,
    @Param('claim_id') claimId: string,
    @Param('id') id: string
  ): Promise<void> {
    const { actor, correlationId } = await this.context(req);
    const payload = await this.reads.downloadClaimAttachment(
      actor,
      claimId,
      id,
      extractClientIp(req),
      correlationId
    );
    writeAttachmentDownloadResponse(res, payload, correlationId);
  }
}

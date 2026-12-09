import {
  Controller,
  Get,
  Post,
  Param,
  Body,
  Req,
  Res,
  HttpStatus,
  UseGuards,
  UseFilters,
  Inject,
} from '@nestjs/common';
import { type Request, type Response } from 'express';
import { ExportsService } from './exports.service';
import { validateCreateExportJobDto } from './exports.dto';
import { parseExportHistoryQuery } from './export-history.query';
import { SessionGuard } from '../session/session.guard';
import { RbacSeedGuard } from '../rbac/rbac.guard';
import { ExportsExceptionFilter } from './exports-exception.filter';
import { RbacService } from '../rbac/rbac.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { normalizeCorrelationId } from '@shipde/config';
import { extractClientIp } from '../utils/ip.util';
import { CanonicalApiException } from '../auth/auth.service';
import { ThrottleBucket } from '../throttle/throttle.policy';

@Controller(['api/v1/exports', 'exports'])
@UseGuards(RbacSeedGuard, SessionGuard)
@UseFilters(ExportsExceptionFilter)
export class ExportsController {
  constructor(
    @Inject(ExportsService) private readonly exportsService: ExportsService,
    @Inject(RbacService) private readonly rbacService: RbacService
  ) {}

  private async resolveActor(req: any): Promise<ActorContext> {
    if (req.actorContext) {
      return req.actorContext;
    }
    const actor = await this.rbacService.resolveActorFromSession(req);
    req.actorContext = actor;
    return actor;
  }

  private assertTenantMembership(actor: ActorContext): void {
    if (!actor.merchantId) {
      throw new CanonicalApiException(
        HttpStatus.FORBIDDEN,
        'FORBIDDEN',
        'Yêu cầu không xác định được danh tính cửa hàng',
        false,
        'Vui lòng đăng nhập lại vào cửa hàng của bạn'
      );
    }
  }

  @Post()
  @ThrottleBucket('export')
  async createExport(
    @Body() body: unknown,
    @Req() req: Request,
    @Res() res: Response
  ): Promise<Response> {
    const correlationId = (req as any).correlationId || normalizeCorrelationId();
    const clientIp = extractClientIp(req);
    const actor = await this.resolveActor(req);
    this.assertTenantMembership(actor);

    const validation = validateCreateExportJobDto(body);
    if (!validation.valid || !validation.dto) {
      throw new CanonicalApiException(
        HttpStatus.BAD_REQUEST,
        'VALIDATION_ERROR',
        'Dữ liệu yêu cầu xuất tệp không hợp lệ',
        false,
        'Vui lòng kiểm tra lại loại tài nguyên và định dạng xuất dữ liệu',
        validation.errors
      );
    }

    const result = await this.exportsService.createExportJob(
      actor.merchantId,
      actor,
      validation.dto,
      clientIp,
      correlationId,
      req.get('Idempotency-Key')
    );

    return res.status(HttpStatus.CREATED).json(result);
  }

  @Get()
  async listExports(@Req() req: Request, @Res() res: Response): Promise<Response> {
    const correlationId = (req as any).correlationId || normalizeCorrelationId();
    const actor = await this.resolveActor(req);
    this.assertTenantMembership(actor);
    const query = parseExportHistoryQuery(req.query, actor.merchantId);
    const result = await this.exportsService.listExportJobs(
      actor.merchantId,
      actor,
      query,
      correlationId
    );
    return res.status(HttpStatus.OK).json(result);
  }

  @Get(':id')
  async getExport(
    @Param('id') id: string,
    @Req() req: Request,
    @Res() res: Response
  ): Promise<Response> {
    const correlationId = (req as any).correlationId || normalizeCorrelationId();
    const actor = await this.resolveActor(req);
    this.assertTenantMembership(actor);

    const result = await this.exportsService.getExportJob(
      actor.merchantId,
      actor,
      id,
      correlationId
    );
    return res.status(HttpStatus.OK).json(result);
  }

  @Get(':id/download')
  async downloadExport(
    @Param('id') id: string,
    @Req() req: Request,
    @Res() res: Response
  ): Promise<void> {
    const correlationId = (req as any).correlationId || normalizeCorrelationId();
    const clientIp = extractClientIp(req);
    const actor = await this.resolveActor(req);
    this.assertTenantMembership(actor);

    const download = await this.exportsService.downloadExport(
      actor.merchantId,
      actor,
      id,
      clientIp,
      correlationId
    );

    res.setHeader('Content-Type', download.mimeType);
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Disposition', `attachment; filename="${download.fileName}"`);
    res.setHeader('Content-Length', download.fileSize);
    res.setHeader('X-Export-Checksum', download.checksum);
    res.setHeader('x-correlation-id', correlationId);

    res.status(HttpStatus.OK).send(download.fileBuffer);
  }
}

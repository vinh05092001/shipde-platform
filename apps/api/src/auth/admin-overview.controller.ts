import { Controller, Get, Inject, Query, Req, Res, UseFilters, UseGuards } from '@nestjs/common';
import type { Request, Response } from 'express';
import { sendJson } from '../admin-catalog/admin-catalog.filter';
import { AdminAuthGuard } from './admin-auth.guard';
import { CanonicalExceptionFilter, errorCorrelationId } from './canonical-exception.filter';
import { CanonicalApiException } from './auth.service';
import { AdminOverviewService } from './admin-overview';
import { ThrottleBucket } from '../throttle/throttle.policy';

@Controller('api/v1/admin/overview')
@ThrottleBucket('admin')
@UseGuards(AdminAuthGuard)
@UseFilters(CanonicalExceptionFilter)
export class AdminOverviewController {
  constructor(@Inject(AdminOverviewService) private readonly service: AdminOverviewService) {}

  @Get()
  async overview(
    @Req() req: Request & { userId: string; sessionId: string },
    @Query() query: Record<string, unknown>,
    @Res() res: Response
  ) {
    try {
      const data = await this.service.overview(req, query);
      sendJson(res, 200, { data, meta: { correlation_id: errorCorrelationId(req, res) } });
    } catch (error) {
      if (error instanceof CanonicalApiException) throw error;
      throw new CanonicalApiException(
        503,
        'SERVICE_UNAVAILABLE',
        'Chưa tải được tổng quan nền tảng',
        true
      );
    }
  }
}

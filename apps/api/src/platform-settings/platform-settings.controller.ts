import {
  Body,
  Controller,
  Get,
  Inject,
  Param,
  Post,
  Put,
  Req,
  Res,
  UseFilters,
  UseGuards,
} from '@nestjs/common';
import { normalizeCorrelationId } from '@shipde/config';
import type { Request, Response } from 'express';
import type { Operator } from '../admin-security/admin-security.service';
import { AdminAuthGuard } from '../auth/admin-auth.guard';
import { CanonicalApiException } from '../auth/auth.service';
import { CanonicalExceptionFilter } from '../auth/canonical-exception.filter';
import { isCarrier, settingKey } from './platform-setting-values';
import { PlatformSettingsService } from './platform-settings.service';

type AdminRequest = Request & Operator & { correlationId?: string };

@Controller('api/v1/admin/platform-settings')
@UseGuards(AdminAuthGuard)
@UseFilters(CanonicalExceptionFilter)
export class PlatformSettingsController {
  constructor(@Inject(PlatformSettingsService) private readonly service: PlatformSettingsService) {}

  @Get()
  list(@Req() req: AdminRequest, @Res() res: Response) {
    return this.respond(req, res, () => this.service.list(req));
  }

  @Put(':key')
  save(
    @Param('key') raw: string,
    @Body() body: unknown,
    @Req() req: AdminRequest,
    @Res() res: Response
  ) {
    return this.respond(req, res, (id) => this.service.save(req, settingKey(raw), body, id));
  }

  @Post(':key/check')
  check(@Param('key') raw: string, @Req() req: AdminRequest, @Res() res: Response) {
    return this.respond(req, res, () => {
      if (!isCarrier(raw))
        throw new CanonicalApiException(400, 'VALIDATION_ERROR', 'Không thể kiểm tra mục này.');
      return this.service.check(req, raw);
    });
  }

  private async respond(req: AdminRequest, res: Response, work: (id: string) => Promise<unknown>) {
    const correlation_id = normalizeCorrelationId(req.correlationId);
    res.set('Cache-Control', 'private, no-store').set('x-correlation-id', correlation_id);
    const data = await work(correlation_id);
    res.status(200).json({ data, meta: { correlation_id } });
  }
}

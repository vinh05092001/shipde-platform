import { Controller, Get, Inject, Req, Res, UseFilters, UseGuards } from '@nestjs/common';
import { normalizeCorrelationId } from '@shipde/config';
import type { Request, Response } from 'express';
import { CanonicalApiException } from '../auth/auth.service';
import { CanonicalExceptionFilter } from '../auth/canonical-exception.filter';
import { SessionGuard } from '../session/session.guard';
import { PlatformSettingsRuntime } from './platform-settings-runtime';

@Controller('api/v1/ui-config')
@UseGuards(SessionGuard)
@UseFilters(CanonicalExceptionFilter)
export class UiConfigController {
  constructor(
    @Inject(PlatformSettingsRuntime) private readonly settings: PlatformSettingsRuntime
  ) {}

  @Get()
  async read(@Req() req: Request & { correlationId?: string }, @Res() res: Response) {
    const correlation_id = normalizeCorrelationId(req.correlationId);
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('x-correlation-id', correlation_id);
    const station_lookup = await this.settings.flag('ghn_station_lookup').catch(() => {
      throw new CanonicalApiException(
        503,
        'SERVICE_UNAVAILABLE',
        'Chưa thể tải cấu hình hiển thị',
        true
      );
    });
    // Only the dedicated browser key may leave runtime settings. A broken map configuration
    // must not take down the station list or reveal vault/provider diagnostics.
    const maps = await this.settings.maps().catch(() => null);
    const key = maps?.primary.trim();
    const maps_embed_key = key && /^[\x21-\x7e]{5,4096}$/.test(key) ? key : null;
    res
      .status(200)
      .setHeader('Content-Type', 'application/json; charset=utf-8')
      .end(JSON.stringify({ data: { maps_embed_key, station_lookup }, meta: { correlation_id } }));
  }
}

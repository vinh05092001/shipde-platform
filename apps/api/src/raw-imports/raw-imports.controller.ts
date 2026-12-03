import {
  Body,
  Controller,
  Get,
  Inject,
  Param,
  Post,
  Query,
  Req,
  Res,
  UseFilters,
  UseGuards,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { normalizeCorrelationId } from '@shipde/config';
import { CanonicalApiException } from '../auth/auth.service';
import { PermissionsGuard, RbacSeedGuard, RequirePermissions } from '../rbac/rbac.guard';
import type { ActorContext } from '../rbac/rbac.dto';
import { SessionGuard } from '../session/session.guard';
import { extractClientIp } from '../utils/ip.util';
import { uploadInput } from './raw-import-input';
import { RawImportsExceptionFilter } from './raw-imports-exception.filter';
import { RawImportsService } from './raw-imports.service';

const IMPORT_PERMISSION = 'reconciliation:import_settlement_bank';
type ShopRequest = Request & { correlationId?: string; actorContext?: ActorContext };

function actorOf(req: ShopRequest): ActorContext {
  const actor = req.actorContext;
  if (!actor?.merchantId || !actor.userId) {
    throw new CanonicalApiException(403, 'FORBIDDEN', 'Cần phiên làm việc của cửa hàng');
  }
  return actor;
}

/** FEAT-IMP-01 A1: immutable raw statement files. Body parsing: raw-import-body-parser.ts. */
@Controller('api/v1/raw-imports')
@UseGuards(RbacSeedGuard, SessionGuard, PermissionsGuard)
@RequirePermissions(IMPORT_PERMISSION)
@UseFilters(RawImportsExceptionFilter)
export class RawImportsController {
  constructor(@Inject(RawImportsService) private readonly rawImports: RawImportsService) {}

  @Post()
  async upload(
    @Body() body: unknown,
    @Query() query: Record<string, unknown>,
    @Req() req: ShopRequest,
    @Res() res: Response
  ) {
    const correlationId = req.correlationId || normalizeCorrelationId();
    const actor = actorOf(req);
    const data = await this.rawImports.upload(uploadInput(query, body), {
      actor,
      correlationId,
      clientIp: extractClientIp(req),
    });
    return res
      .status(data.duplicate ? 200 : 201)
      .json({ data, meta: { correlation_id: correlationId } });
  }

  @Get()
  async list(@Query() query: Record<string, unknown>, @Req() req: ShopRequest) {
    const data = await this.rawImports.list(actorOf(req).merchantId, query);
    return { data, meta: { correlation_id: req.correlationId || normalizeCorrelationId() } };
  }

  @Get(':id')
  async get(@Param('id') id: string, @Req() req: ShopRequest) {
    const data = await this.rawImports.get(actorOf(req).merchantId, id);
    return { data, meta: { correlation_id: req.correlationId || normalizeCorrelationId() } };
  }
}

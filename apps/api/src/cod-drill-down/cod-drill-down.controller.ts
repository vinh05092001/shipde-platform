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
import type { Response } from 'express';
import { normalizeCorrelationId } from '@shipde/config';
import type { CodDrillDownResponse } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { CodLedgerFilter } from '../cod-ledger/cod-ledger.filter';
import { COD_LEDGER_PERMISSION } from '../cod-ledger/cod-ledger.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { PermissionsGuard, RbacSeedGuard, RequirePermissions } from '../rbac/rbac.guard';
import { SessionGuard } from '../session/session.guard';
import { CodDrillDownService } from './cod-drill-down.service';

type DrillRequest = {
  correlationId?: string;
  actorContext?: ActorContext;
  originalUrl?: string;
  url?: string;
};

/**
 * D8: whether the request target sends a query parameter. Read from the raw target, not the parsed
 * object: node:querystring keeps only the first 1000 `&` pieces, so a parameter after 1000
 * separators parses to {}. As Express, the query ends at `#` and empty pieces are no parameter.
 */
export function sendsQueryParameter(target: string): boolean {
  const start = target.indexOf('?');
  if (start < 0) return false;
  const end = target.indexOf('#', start);
  return /[^&]/.test(target.slice(start + 1, end < 0 ? undefined : end));
}

/** FEAT-REP-01 A1: getCodLedgerDrillDown, from one COD ledger line to its source rows. */
@Controller('api/v1/cod-ledger')
@UseGuards(RbacSeedGuard, SessionGuard, PermissionsGuard)
@UseFilters(CodLedgerFilter)
@RequirePermissions(COD_LEDGER_PERMISSION)
export class CodDrillDownController {
  constructor(@Inject(CodDrillDownService) private readonly drill: CodDrillDownService) {}

  @Get(':shipmentId/drill-down')
  async get(
    @Req() req: DrillRequest,
    @Res() res: Response,
    @Param('shipmentId') shipmentId: string,
    @Query() raw: Record<string, unknown>
  ): Promise<void> {
    const actor = req.actorContext;
    // The tenant comes only from the session; platform sessions without a shop are denied first.
    if (!actor?.merchantId || !actor.userId) {
      throw new CanonicalApiException(403, 'FORBIDDEN', 'Cần phiên làm việc của cửa hàng');
    }
    // The operation takes no query parameters; names and values are never echoed.
    if (Object.keys(raw).length > 0 || sendsQueryParameter(req.originalUrl ?? req.url ?? '')) {
      throw new CanonicalApiException(
        400,
        'VALIDATION_ERROR',
        'Tham số sổ COD không hợp lệ',
        false,
        undefined,
        [{ field: 'query', code: 'UNKNOWN_FIELD', message: 'Kiểm tra trường này' }]
      );
    }
    const body: CodDrillDownResponse = {
      data: await this.drill.drill(actor, shipmentId),
      meta: { correlation_id: normalizeCorrelationId(req.correlationId) },
    };
    // Not cacheable; end() bypasses Express send(), so no ETag and never a 304.
    res
      .status(200)
      .setHeader('Cache-Control', 'private, no-store')
      .setHeader('Content-Type', 'application/json; charset=utf-8')
      .end(JSON.stringify(body));
  }
}

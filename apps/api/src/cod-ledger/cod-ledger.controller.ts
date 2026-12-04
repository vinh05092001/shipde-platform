import { Controller, Get, Inject, Query, Req, Res, UseFilters, UseGuards } from '@nestjs/common';
import type { Response } from 'express';
import { normalizeCorrelationId } from '@shipde/config';
import type { CodLedgerListResponse } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { PermissionsGuard, RbacSeedGuard, RequirePermissions } from '../rbac/rbac.guard';
import { SessionGuard } from '../session/session.guard';
import { ledgerQuery } from './cod-ledger-input';
import { CodLedgerFilter } from './cod-ledger.filter';
import { COD_LEDGER_PERMISSION, CodLedgerService } from './cod-ledger.service';

type LedgerRequest = { correlationId?: string; actorContext?: ActorContext };

/** FEAT-COD-01 A1/A2: listCodLedger with the bank leg, period and summary. */
@Controller('api/v1/cod-ledger')
@UseGuards(RbacSeedGuard, SessionGuard, PermissionsGuard)
@UseFilters(CodLedgerFilter)
@RequirePermissions(COD_LEDGER_PERMISSION)
export class CodLedgerController {
  constructor(@Inject(CodLedgerService) private readonly ledger: CodLedgerService) {}

  @Get()
  async list(
    @Req() req: LedgerRequest,
    @Res() res: Response,
    @Query() raw: Record<string, unknown>
  ): Promise<void> {
    const actor = req.actorContext;
    // The tenant comes only from the session; platform sessions without a shop are denied.
    if (!actor?.merchantId || !actor.userId) {
      throw new CanonicalApiException(403, 'FORBIDDEN', 'Cần phiên làm việc của cửa hàng');
    }
    // Authorize before validating: the guard already ran, and the service re-checks in its snapshot.
    const query = ledgerQuery(raw);
    const { data, bank_legs, summary } = await this.ledger.list(actor, query);
    const body: CodLedgerListResponse = {
      data,
      bank_legs,
      summary,
      meta: {
        correlation_id: normalizeCorrelationId(req.correlationId),
        page: query.page,
        page_size: query.page_size,
      },
    };
    // Not cacheable; end() bypasses Express send(), so no ETag and never a 304.
    res
      .status(200)
      .setHeader('Cache-Control', 'private, no-store')
      .setHeader('Content-Type', 'application/json; charset=utf-8')
      .end(JSON.stringify(body));
  }
}

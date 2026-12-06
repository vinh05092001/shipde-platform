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
import type { Request, Response } from 'express';
import { normalizeCorrelationId } from '@shipde/config';
import type {
  MissingStatementHistoryResponse,
  MissingStatementListResponse,
} from '@shipde/contracts';
import { AuditDashboardGuard } from '../audit-dashboard/audit-dashboard.controller';
import { CanonicalApiException } from '../auth/auth.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { RbacSeedGuard } from '../rbac/rbac.guard';
import { SessionGuard } from '../session/session.guard';
import { SettlementPoliciesExceptionFilter } from '../settlement-policies/settlement-policies.filter';
import { listInput } from '../settlement-policies/settlement-policy-input';
import { MissingStatementListService } from './missing-statement-list.service';

const MAX_HISTORY_SEQUENCE = 2_147_483_647;

type ListRequest = Request & { correlationId?: string; actorContext?: ActorContext };

/**
 * FEAT-MIS-01 A2: listMissingStatements. The FEAT-DASH-03 guard admits either audit grant (D11);
 * the service re-checks session, permission and grants in its own snapshot.
 */
@Controller('api/v1/missing-statements')
@UseGuards(RbacSeedGuard, SessionGuard, AuditDashboardGuard)
@UseFilters(SettlementPoliciesExceptionFilter)
export class MissingStatementListController {
  constructor(
    @Inject(MissingStatementListService) private readonly service: MissingStatementListService
  ) {}

  @Get()
  async list(
    @Req() req: ListRequest,
    @Res() res: Response,
    @Query() query: Record<string, unknown>
  ): Promise<void> {
    const actor = shopActor(req);
    const q = listInput(query);
    const { items, has_more } = await this.service.list(actor, q);
    const body: MissingStatementListResponse = {
      data: items,
      meta: {
        correlation_id: req.correlationId || normalizeCorrelationId(),
        page: q.page,
        page_size: q.page_size,
        has_more,
      },
    };
    send(res, body);
  }

  @Get(':shipment_id/history')
  async history(
    @Req() req: ListRequest,
    @Res() res: Response,
    @Param('shipment_id') shipmentId: string,
    @Query() query: Record<string, unknown>
  ): Promise<void> {
    const actor = shopActor(req);
    const cursor = historyCursor(query);
    const body: MissingStatementHistoryResponse = {
      data: await this.service.history(actor, shipmentId, cursor),
      meta: { correlation_id: req.correlationId || normalizeCorrelationId() },
    };
    send(res, body);
  }
}

function shopActor(req: ListRequest): ActorContext {
  const actor = req.actorContext;
  if (!actor?.merchantId || !actor.userId) {
    throw new CanonicalApiException(403, 'FORBIDDEN', 'Cần phiên làm việc của cửa hàng');
  }
  return actor;
}

function historyCursor(query: Record<string, unknown>): number | undefined {
  const raw = query.before_sequence;
  if (!Object.keys(query).length) return undefined;
  if (
    Object.keys(query).length !== 1 ||
    typeof raw !== 'string' ||
    !/^[1-9]\d{0,9}$/.test(raw) ||
    Number(raw) > MAX_HISTORY_SEQUENCE
  ) {
    throw new CanonicalApiException(400, 'VALIDATION_ERROR', 'Mốc lịch sử không hợp lệ', false);
  }
  return Number(raw);
}

function send(res: Response, body: unknown): void {
  // end() avoids Express ETags and 304 responses for private session data.
  res
    .status(200)
    .setHeader('Cache-Control', 'private, no-store')
    .setHeader('Content-Type', 'application/json; charset=utf-8')
    .end(JSON.stringify(body));
}

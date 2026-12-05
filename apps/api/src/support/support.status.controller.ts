import {
  Body,
  Controller,
  Inject,
  Param,
  Patch,
  Req,
  Res,
  UseFilters,
  UseGuards,
} from '@nestjs/common';
import type { Response } from 'express';
import { normalizeCorrelationId } from '@shipde/config';
import { RbacSeedGuard } from '../rbac/rbac.guard';
import { RbacService } from '../rbac/rbac.service';
import { SessionGuard } from '../session/session.guard';
import { type ShopSession, send } from './support.reply.controller';
import { SupportStatusService } from './support.status.service';
import { SupportThreadFilter } from './support-thread.filter';

/** FEAT-SUP-01 A3: the shop reopens a resolved ticket; same envelope and no-store as the thread. */
@Controller('api/v1/support/requests/:id/status')
@UseGuards(SessionGuard, RbacSeedGuard)
@UseFilters(SupportThreadFilter)
export class SupportStatusController {
  constructor(
    @Inject(RbacService) private readonly rbac: RbacService,
    @Inject(SupportStatusService) private readonly statuses: SupportStatusService
  ) {}

  @Patch()
  async change(
    @Req() session: ShopSession,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res() res: Response
  ) {
    const actor = await this.rbac.resolveActorFromSession(session);
    const cid = normalizeCorrelationId(session.correlationId);
    const out = await this.statuses.change(actor, id, body, cid);
    send(res, 200, { ...out, meta: { correlation_id: cid } });
  }
}

import {
  Body,
  Controller,
  Get,
  Headers,
  Inject,
  Param,
  Post,
  Query,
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
import { SupportReplyService } from './support.reply.service';
import { SupportThreadFilter } from './support-thread.filter';

export type ShopSession = {
  merchantId: string;
  userId: string;
  sessionId: string;
  correlationId?: string;
};

/** Written with res.end and `private, no-store`, so Express adds no ETag and 304 cannot occur. */
export function send(res: Response, status: number, body: unknown) {
  res
    .status(status)
    .setHeader('Cache-Control', 'private, no-store')
    .setHeader('Content-Type', 'application/json; charset=utf-8')
    .end(JSON.stringify(body));
}

@Controller('api/v1/support/requests/:id/replies')
@UseGuards(SessionGuard, RbacSeedGuard)
@UseFilters(SupportThreadFilter)
export class SupportReplyController {
  constructor(
    @Inject(RbacService) private readonly rbac: RbacService,
    @Inject(SupportReplyService) private readonly replies: SupportReplyService
  ) {}

  @Post()
  async add(
    @Req() session: ShopSession,
    @Param('id') id: string,
    @Body() body: unknown,
    @Headers('idempotency-key') key: unknown,
    @Res() res: Response
  ) {
    const actor = await this.rbac.resolveActorFromSession(session);
    const cid = normalizeCorrelationId(session.correlationId);
    const out = await this.replies.add(actor, id, body, key, cid);
    send(res, 201, { ...out, meta: { correlation_id: cid } });
  }

  @Get()
  async list(
    @Req() session: ShopSession,
    @Param('id') id: string,
    @Query() query: Record<string, unknown>,
    @Res() res: Response
  ) {
    const actor = await this.rbac.resolveActorFromSession(session);
    const cid = normalizeCorrelationId(session.correlationId);
    send(res, 200, await this.replies.thread(actor, id, query, cid));
  }
}

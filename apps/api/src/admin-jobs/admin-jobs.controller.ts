import {
  Controller,
  Get,
  HttpCode,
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
import type { OutboxEventCommandResponse, OutboxEventListResponse } from '@shipde/contracts';
import { SessionGuard } from '../session/session.guard';
import { AdminJobsExceptionFilter, sendJson } from './admin-jobs-exception.filter';
import { AdminJobsService, sessionInvalid } from './admin-jobs.service';
import type { CommandBodyRequest } from './outbox-command-body';
import type { OutboxCommandKind } from './outbox-command';
import { OutboxCommandService } from './outbox-command.service';

type OperatorRequest = Request &
  Pick<CommandBodyRequest, 'outboxCommand'> & {
    correlationId?: string;
    userId?: string;
    sessionId?: string;
  };

/** FEAT-ADM-02 A1: listAdminOutboxEvents; A2: requeue and discard a dead letter. */
@Controller('api/v1/admin/jobs')
@UseGuards(SessionGuard)
@UseFilters(AdminJobsExceptionFilter)
export class AdminJobsController {
  constructor(
    @Inject(AdminJobsService) private readonly jobs: AdminJobsService,
    @Inject(OutboxCommandService) private readonly commands: OutboxCommandService
  ) {}

  // D1: SessionGuard proves the session; the service re-reads it and the PLATFORM_ADMIN role.
  @Get('outbox-events')
  async listOutbox(
    @Req() req: OperatorRequest,
    @Res() res: Response,
    @Query('status') status: unknown,
    @Query('page') page: unknown,
    @Query('page_size') pageSize: unknown
  ): Promise<void> {
    const correlation_id = req.correlationId || normalizeCorrelationId();
    const { userId, sessionId } = req;
    if (!userId || !sessionId) throw sessionInvalid();
    const raw = { status, page, page_size: pageSize };
    const { query, items, counts, total } = await this.jobs.listOutbox({ userId, sessionId }, raw);
    const body: OutboxEventListResponse = {
      data: items,
      meta: { correlation_id, ...query, total, counts },
    };
    sendJson(res, 200, body);
  }

  @Post('outbox-events/:id/requeue')
  @HttpCode(200)
  async requeue(@Req() req: OperatorRequest, @Res() res: Response, @Param('id') id: unknown) {
    await this.command('requeue', req, res, id);
  }

  @Post('outbox-events/:id/discard')
  @HttpCode(200)
  async discard(@Req() req: OperatorRequest, @Res() res: Response, @Param('id') id: unknown) {
    await this.command('discard', req, res, id);
  }

  private async command(kind: OutboxCommandKind, req: OperatorRequest, res: Response, id: unknown) {
    const correlation_id = req.correlationId || normalizeCorrelationId();
    const { userId, sessionId } = req;
    if (!userId || !sessionId) throw sessionInvalid();
    const data = await this.commands.run(
      { userId, sessionId },
      { kind, id, body: req.outboxCommand, correlationId: correlation_id }
    );
    const body: OutboxEventCommandResponse = { data, meta: { correlation_id } };
    sendJson(res, 200, body);
  }
}

import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  Param,
  Put,
  Query,
  Req,
  UseFilters,
  UseGuards,
} from '@nestjs/common';
import { normalizeCorrelationId } from '@shipde/config';
import { RbacSeedGuard } from '../rbac/rbac.guard';
import { RbacService } from '../rbac/rbac.service';
import { SessionGuard } from '../session/session.guard';
import { DraftsExceptionFilter } from './drafts-exception.filter';
import { draftDiscardVersion, draftForm, draftSave } from './drafts.forms';
import { DraftsService } from './drafts.service';

type ShopSession = {
  merchantId: string;
  userId: string;
  sessionId: string;
  correlationId?: string;
};

/** FEAT-COM-08 Slice A1: save, recover and discard the caller's own form draft. */
@Controller('api/v1/drafts')
@UseGuards(SessionGuard, RbacSeedGuard)
@UseFilters(DraftsExceptionFilter)
export class DraftsController {
  constructor(
    @Inject(RbacService) private readonly rbac: RbacService,
    @Inject(DraftsService) private readonly drafts: DraftsService
  ) {}

  @Get(':formKey')
  async read(@Req() session: ShopSession, @Param('formKey') formKey: string) {
    const form = draftForm(formKey);
    const data = await this.drafts.read(await this.rbac.resolveActorFromSession(session), form);
    return { data, meta: { correlation_id: normalizeCorrelationId(session.correlationId) } };
  }

  @Put(':formKey')
  async save(
    @Req() session: ShopSession,
    @Param('formKey') formKey: string,
    @Body() body: unknown
  ) {
    const form = draftForm(formKey);
    const input = draftSave(form, body);
    const actor = await this.rbac.resolveActorFromSession(session);
    const correlationId = normalizeCorrelationId(session.correlationId);
    const data = await this.drafts.save(actor, form, input, correlationId);
    return { data, meta: { correlation_id: correlationId } };
  }

  @Delete(':formKey')
  @HttpCode(204)
  async discard(
    @Req() session: ShopSession,
    @Param('formKey') formKey: string,
    @Query() query: unknown
  ) {
    const form = draftForm(formKey);
    const version = draftDiscardVersion(query);
    const actor = await this.rbac.resolveActorFromSession(session);
    const correlationId = normalizeCorrelationId(session.correlationId);
    await this.drafts.discard(actor, form, version, correlationId);
  }
}

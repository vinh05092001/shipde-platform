import {
  Body,
  Controller,
  Get,
  Header,
  Headers,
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
import type { Response } from 'express';
import { normalizeCorrelationId } from '@shipde/config';
import { SessionGuard } from '../session/session.guard';
import {
  RequireCarrierGrant,
  supportAccessRequired,
  SupportGrantGuard,
  type SupportGrantRow,
} from '../support-access/support-grant.guard';
import { pageInput } from './carrier-account-input';
import { CarrierAccountsExceptionFilter } from './carrier-accounts-exception.filter';
import { CarrierAccountsService } from './carrier-accounts.service';
import { CredentialLifecycleService } from '../carrier-credentials/credential-lifecycle.service';
import { SupportCarrierProbe } from './support-carrier-probe';

type Request = {
  userId?: string;
  sessionId?: string;
  supportGrant?: SupportGrantRow;
  correlationId?: string;
};

function context(req: Request, merchantId: string) {
  if (!req.userId || !req.sessionId || req.supportGrant?.purpose !== 'CARRIER_CONNECTION')
    throw supportAccessRequired();
  return {
    actor: { userId: req.userId, sessionId: req.sessionId, merchantId: merchantId.toLowerCase() },
    support: { grantId: req.supportGrant.id },
    correlation_id: normalizeCorrelationId(req.correlationId),
  };
}

@Controller('api/v1/admin/shops/:merchantId/carrier-accounts')
@RequireCarrierGrant()
@UseGuards(SessionGuard, SupportGrantGuard)
@UseFilters(CarrierAccountsExceptionFilter)
export class SupportCarrierAccountsController {
  constructor(
    @Inject(CarrierAccountsService) private readonly accounts: CarrierAccountsService,
    @Inject(SupportCarrierProbe) private readonly probes: SupportCarrierProbe,
    @Inject(CredentialLifecycleService) private readonly credentials: CredentialLifecycleService
  ) {}

  @Get()
  async list(
    @Req() req: Request,
    @Param('merchantId') shop: string,
    @Res() res: Response,
    @Query('page') page: unknown,
    @Query('page_size') size: unknown
  ) {
    const { actor, support, correlation_id } = context(req, shop);
    const paging = pageInput(page, size);
    const data = await this.accounts.list(actor, paging, correlation_id, support);
    res
      .status(200)
      .setHeader('Cache-Control', 'private, no-store')
      .setHeader('Content-Type', 'application/json; charset=utf-8')
      .end(
        JSON.stringify({
          data,
          meta: { correlation_id, ...paging, can_write: req.supportGrant?.scope === 'READ_WRITE' },
        })
      );
  }

  @Post()
  @HttpCode(202)
  async connect(
    @Req() req: Request,
    @Param('merchantId') shop: string,
    @Body() body: unknown,
    @Headers('idempotency-key') key: string | undefined
  ) {
    const { actor, support, correlation_id } = context(req, shop);
    const data = await this.accounts.connect(actor, body, key, correlation_id, support);
    return { data, meta: { correlation_id } };
  }

  @Get(':id/test')
  @Header('Cache-Control', 'private, no-store')
  @HttpCode(200)
  async check(@Req() req: Request, @Param('merchantId') shop: string, @Param('id') id: string) {
    const { actor, support, correlation_id } = context(req, shop);
    const data = await this.probes.check(actor, support, id);
    return { data, meta: { correlation_id } };
  }

  @Get(':id/connect-result/:commandId')
  @Header('Cache-Control', 'private, no-store')
  async result(
    @Req() req: Request,
    @Param('merchantId') shop: string,
    @Param('id') id: string,
    @Param('commandId') command: string
  ) {
    const { actor, support, correlation_id } = context(req, shop);
    const data = await this.probes.result(actor, support, id, command);
    return { data, meta: { correlation_id } };
  }

  @Post(':id/credential/rotate')
  @HttpCode(200)
  async rotate(
    @Req() req: Request,
    @Param('merchantId') shop: string,
    @Param('id') id: string,
    @Body() body: unknown,
    @Headers('idempotency-key') key: string | undefined
  ) {
    const { actor, support, correlation_id } = context(req, shop);
    const data = await this.credentials.rotate(actor, id, body, key, correlation_id, support);
    return { data, meta: { correlation_id } };
  }
}

import {
  ArgumentsHost,
  Catch,
  Controller,
  Get,
  HttpException,
  Inject,
  Module,
  Req,
  Res,
  UseFilters,
  UseGuards,
  type ExceptionFilter,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { randomUUID } from 'node:crypto';
import { formatStructuredLog } from '@shipde/config';
import { AdminAuthGuard } from '../auth/admin-auth.guard';
import { AdminFinanceService, type FinanceActor } from './admin-finance.service';
import {
  canonicalError,
  sendJson,
  logCorrelation,
} from '../admin-jobs/admin-jobs-exception.filter';
import { PrismaModule } from '../prisma/prisma.module';
import { ThrottleBucket } from '../throttle/throttle.policy';
import { SessionModule } from '../session/session.module';

type FinanceRequest = Request & FinanceActor & { correlationId?: string };
function correlation(req: FinanceRequest, res: Response) {
  const safe = logCorrelation(req.correlationId ?? '');
  const id = safe.startsWith('withheld:') ? randomUUID() : safe;
  req.correlationId = id;
  res.setHeader('x-correlation-id', id);
  return id;
}
@Catch()
class FinanceErrors implements ExceptionFilter {
  catch(err: unknown, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const req = ctx.getRequest<FinanceRequest>();
    const res = ctx.getResponse<Response>();
    const id = correlation(req, res);
    const status = err instanceof HttpException ? err.getStatus() : 503;
    const error =
      status < 500 && err instanceof HttpException
        ? canonicalError(err.getResponse(), status)
        : null;
    console.warn(
      formatStructuredLog({
        service: 'api',
        level: 'warn',
        message: 'ADMIN_FINANCE_USAGE_READ',
        correlationId: id,
        metadata: {
          actor: req.userId,
          period:
            typeof req.query.period === 'string' &&
            /^[2-9]\d{3}-(0[1-9]|1[0-2])$/.test(req.query.period)
              ? req.query.period
              : undefined,
          outcome: error ? status : 503,
        },
      })
    );
    sendJson(res, error ? status : 503, {
      error: error ?? {
        code: 'SERVICE_UNAVAILABLE',
        message: 'Chưa tải được mức sử dụng',
        retryable: true,
      },
      meta: { correlation_id: id },
    });
  }
}

@Controller('api/v1/admin/finance')
@ThrottleBucket('admin')
@UseGuards(AdminAuthGuard)
@UseFilters(FinanceErrors)
class FinanceController {
  constructor(@Inject(AdminFinanceService) private readonly finance: AdminFinanceService) {}
  @Get('usage-preview')
  async preview(@Req() req: FinanceRequest, @Res() res: Response) {
    const id = correlation(req, res);
    const override = Object.keys(req.headers).some((k) => /^x-(shop|tenant|merchant)(-|$)/.test(k));
    const data = await this.finance.read(req, req.query, override, id);
    sendJson(res, 200, { data, meta: { correlation_id: id } });
  }
}

@Module({
  imports: [PrismaModule, SessionModule],
  controllers: [FinanceController],
  providers: [AdminAuthGuard, AdminFinanceService],
})
export class AdminFinanceModule {}

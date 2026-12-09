import {
  type ArgumentsHost,
  Body,
  Catch,
  Controller,
  type ExceptionFilter,
  Get,
  HttpException,
  Inject,
  Module,
  Param,
  Put,
  Req,
  Res,
  UseFilters,
  UseGuards,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { randomUUID } from 'node:crypto';
import type { ShopLifecycleResponse } from '@shipde/contracts';
import {
  canonicalError,
  logCorrelation,
  sendJson,
} from '../admin-jobs/admin-jobs-exception.filter';
import { AdminAuthGuard } from '../auth/admin-auth.guard';
import { PrismaModule } from '../prisma/prisma.module';
import { SessionModule } from '../session/session.module';
import { type LifecycleOperator, ShopLifecycleService } from './shop-lifecycle.service';

type LifecycleRequest = Request & LifecycleOperator & { correlationId?: string };

function correlation(req: LifecycleRequest, res: Response) {
  const safe = logCorrelation(req.correlationId ?? '');
  const id = safe.startsWith('withheld:') ? randomUUID() : safe;
  req.correlationId = id;
  res.setHeader('x-correlation-id', id);
  return id;
}

/** Canonical envelope for every outcome; anything unexpected is a retryable 503. */
@Catch()
class LifecycleErrors implements ExceptionFilter {
  catch(err: unknown, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const res = ctx.getResponse<Response>();
    const id = correlation(ctx.getRequest<LifecycleRequest>(), res);
    const status = err instanceof HttpException ? err.getStatus() : 503;
    const error =
      status < 500 && err instanceof HttpException
        ? canonicalError(err.getResponse(), status)
        : null;
    sendJson(res, error ? status : 503, {
      error: error ?? {
        code: 'SERVICE_UNAVAILABLE',
        message: 'Chưa xử lý được trạng thái cửa hàng',
        retryable: true,
      },
      meta: { correlation_id: id },
    });
  }
}

/** FEAT-ADM-05: getShopLifecycle and setShopLifecycle for the platform admin (D1, D2). */
@Controller('api/v1/admin/shops/:merchantId/lifecycle')
@UseGuards(AdminAuthGuard)
@UseFilters(LifecycleErrors)
class ShopLifecycleController {
  constructor(@Inject(ShopLifecycleService) private readonly lifecycle: ShopLifecycleService) {}

  @Get()
  async get(@Param('merchantId') id: string, @Req() req: LifecycleRequest, @Res() res: Response) {
    const correlation_id = correlation(req, res);
    const data = await this.lifecycle.execute(id, req, correlation_id);
    const body: ShopLifecycleResponse = { data, meta: { correlation_id } };
    sendJson(res, 200, body);
  }

  @Put()
  async set(
    @Param('merchantId') id: string,
    @Req() req: LifecycleRequest,
    @Res() res: Response,
    @Body() raw: unknown
  ) {
    const correlation_id = correlation(req, res);
    const data = await this.lifecycle.execute(id, req, correlation_id, { raw });
    const body: ShopLifecycleResponse = { data, meta: { correlation_id } };
    sendJson(res, 200, body);
  }
}

@Module({
  imports: [PrismaModule, SessionModule],
  controllers: [ShopLifecycleController],
  providers: [AdminAuthGuard, ShopLifecycleService],
})
export class ShopLifecycleModule {}

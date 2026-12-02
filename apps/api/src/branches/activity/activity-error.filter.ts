import { ArgumentsHost, Catch, ExceptionFilter, HttpException, HttpStatus } from '@nestjs/common';
import type { Response } from 'express';

@Catch()
export class ActivityErrorFilter implements ExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost) {
    const http = host.switchToHttp();
    const res = http.getResponse<Response>();
    const meta = { correlation_id: http.getRequest().correlationId };
    const payload = exception instanceof HttpException ? exception.getResponse() : null;
    res.set('Cache-Control', 'private, no-store');
    if (
      exception instanceof HttpException &&
      payload &&
      typeof payload === 'object' &&
      'error' in payload
    ) {
      return res.status(exception.getStatus()).json({ error: payload.error, meta });
    }
    return res.status(HttpStatus.SERVICE_UNAVAILABLE).json({
      error: {
        code: 'SERVICE_UNAVAILABLE',
        message: 'Không thể tải lịch sử chi nhánh lúc này',
        retryable: true,
      },
      meta,
    });
  }
}

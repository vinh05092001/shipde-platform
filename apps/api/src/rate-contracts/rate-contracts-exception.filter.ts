import { ArgumentsHost, Catch, ExceptionFilter, HttpException, Logger } from '@nestjs/common';
import type { Request, Response } from 'express';
import { CORRELATION_ID_HEADER, normalizeCorrelationId } from '@shipde/config';

/**
 * Canonical error envelope for /rate-contract-documents (FEAT-RATE-01). Guard exceptions keep
 * their status; any other error becomes a canonical 500 without internal detail. Every body
 * carries meta.correlation_id matching the response header.
 */
@Catch()
export class RateContractsExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger('RateContracts');

  catch(exception: unknown, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const req = ctx.getRequest<Request & { correlationId?: string }>();
    const res = ctx.getResponse<Response>();
    let correlationId = req.correlationId;
    if (!correlationId) {
      correlationId = normalizeCorrelationId();
      res.setHeader(CORRELATION_ID_HEADER, correlationId);
    }
    let status = 500;
    let body: Record<string, unknown> = {
      error: { code: 'INTERNAL_ERROR', message: 'Lỗi hệ thống, vui lòng thử lại', retryable: true },
    };
    if (exception instanceof HttpException) {
      status = exception.getStatus();
      const payload = exception.getResponse();
      body =
        payload && typeof payload === 'object' && 'error' in payload
          ? (payload as Record<string, unknown>)
          : { error: { code: 'HTTP_ERROR', message: exception.message, retryable: false } };
    } else {
      // Name only: messages from Prisma or S3 can carry values and must not reach logs.
      const name = exception instanceof Error ? exception.name : typeof exception;
      this.logger.error(`Unhandled ${name}`, undefined, { correlation_id: correlationId });
    }
    res.status(status).json({ ...body, meta: { correlation_id: correlationId } });
  }
}

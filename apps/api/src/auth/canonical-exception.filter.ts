import { ExceptionFilter, Catch, ArgumentsHost } from '@nestjs/common';
import { Request, Response } from 'express';
import { CORRELATION_ID_HEADER, normalizeCorrelationId } from '@shipde/config';
import { CanonicalApiException } from './auth.service';

/** The correlation id the middleware set, or a new one also sent as the response header. */
export function errorCorrelationId(req: Request, res: Response): string {
  const existing = (req as Request & { correlationId?: string }).correlationId;
  if (existing) return existing;
  const correlationId = normalizeCorrelationId();
  res.setHeader(CORRELATION_ID_HEADER, correlationId);
  return correlationId;
}

@Catch(CanonicalApiException)
export class CanonicalExceptionFilter implements ExceptionFilter {
  catch(exception: CanonicalApiException, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();
    const status = exception.getStatus();
    const payload = exception.getResponse();

    if (exception.retryAfterSeconds !== undefined) {
      response.setHeader('Retry-After', exception.retryAfterSeconds.toString());
    }

    const correlationId = errorCorrelationId(ctx.getRequest<Request>(), response);
    response
      .status(status)
      .json({ ...(payload as object), meta: { correlation_id: correlationId } });
  }
}

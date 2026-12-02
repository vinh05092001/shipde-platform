import { ArgumentsHost, Catch, ExceptionFilter, HttpException, Logger } from '@nestjs/common';
import type { Request, Response } from 'express';
import { CORRELATION_ID_HEADER, normalizeCorrelationId } from '@shipde/config';

const CODES: Record<number, string> = {
  400: 'VALIDATION_ERROR',
  401: 'UNAUTHENTICATED',
  403: 'FORBIDDEN',
  404: 'NOT_FOUND',
  409: 'CONFLICT',
};

const GENERIC = 'Yêu cầu không được xử lý';
const UNAVAILABLE = { code: 'SERVICE_UNAVAILABLE', message: GENERIC, retryable: true };

/** The `error` object of a CanonicalApiException: an object with a string code and message. */
function canonicalError(payload: unknown): Record<string, unknown> | null {
  if (!payload || typeof payload !== 'object' || !('error' in payload)) return null;
  const error = (payload as { error: unknown }).error;
  if (!error || typeof error !== 'object' || Array.isArray(error)) return null;
  const { code, message } = error as Record<string, unknown>;
  return typeof code === 'string' && typeof message === 'string'
    ? (error as Record<string, unknown>)
    : null;
}

/**
 * Canonical envelope for every /policies/claims error (FEAT-CLP-01 D7). Canonical exceptions pass
 * through; other HTTP errors get a generic code (5xx: 503); anything else is 500 INTERNAL_ERROR.
 */
@Catch()
export class ClaimPoliciesExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(ClaimPoliciesExceptionFilter.name);

  catch(exception: unknown, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const req = ctx.getRequest<Request & { correlationId?: string }>();
    const res = ctx.getResponse<Response>();
    let correlation_id = req.correlationId;
    if (!correlation_id) {
      correlation_id = normalizeCorrelationId();
      res.setHeader(CORRELATION_ID_HEADER, correlation_id);
    }
    res.setHeader('Cache-Control', 'private, no-store');
    const meta = { correlation_id };
    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      const payload = exception.getResponse();
      const canonical = canonicalError(exception.getResponse());
      if (canonical) {
        // The shared in-transaction session recheck (RbacService.lockAndAuthorizeActor) omits the
        // SessionInvalid contract's next_action; add it so a revoked session still says LOGIN.
        if (status === 401 && canonical.code === 'SESSION_INVALID' && !canonical.next_action) {
          return res.status(status).json({ error: { ...canonical, next_action: 'LOGIN' }, meta });
        }
        return res.status(status).json({ error: canonical, meta });
      }
      // A plain Nest error (e.g. BadRequestException) carries `error: "Bad Request"`: never forward it.
      if (status >= 500) return res.status(503).json({ error: UNAVAILABLE, meta });
      const error = { code: CODES[status] ?? 'HTTP_ERROR', message: GENERIC, retryable: false };
      return res.status(status).json({ error, meta });
    }
    // Only the error class is logged: driver messages can echo query arguments.
    const kind = exception instanceof Error ? exception.name : typeof exception;
    this.logger.error(`claim policy request failed kind=${kind} correlation_id=${correlation_id}`);
    return res.status(500).json({
      error: { code: 'INTERNAL_ERROR', message: 'Lỗi hệ thống, vui lòng thử lại', retryable: true },
      meta,
    });
  }
}

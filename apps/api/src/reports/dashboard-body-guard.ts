import type { IncomingMessage, ServerResponse } from 'node:http';
import { CORRELATION_ID_HEADER, normalizeCorrelationId } from '@shipde/config';
import { hasBody } from '../tracking/tracking-body-guard';

/** The dashboard route as Express matches it: case-insensitive, optional trailing slash. */
const DASHBOARD_PATH = /^\/api\/v1\/reports\/dashboard\/?$/i;

type BodyRequest = IncomingMessage & { path?: string };

/**
 * D6: the dashboard read takes no body. Registered in `applyBodyParsers` before the global JSON
 * parser, it answers any GET body with the canonical 400 without reading it (so no 413/415 and no
 * parser error page) and leaves every other request untouched.
 */
export function registerDashboardBodyGuard(app: { use: (...args: any[]) => unknown }): void {
  app.use(function dashboardBodyGuard(req: BodyRequest, res: ServerResponse, next: () => void) {
    const pathname = req.path ?? (req.url ?? '').split('?')[0];
    if (req.method !== 'GET' || !DASHBOARD_PATH.test(pathname) || !hasBody(req.headers))
      return next();
    req.resume();
    const raw = req.headers[CORRELATION_ID_HEADER];
    const correlationId = normalizeCorrelationId(Array.isArray(raw) ? raw[0] : raw);
    res.writeHead(400, {
      [CORRELATION_ID_HEADER]: correlationId,
      'Cache-Control': 'private, no-store',
      'Content-Type': 'application/json; charset=utf-8',
    });
    res.end(
      JSON.stringify({
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Yêu cầu xem tổng quan không nhận nội dung',
          retryable: false,
          fields: [{ field: 'body', code: 'NOT_ALLOWED', message: 'Bỏ nội dung yêu cầu' }],
        },
        meta: { correlation_id: correlationId },
      })
    );
  });
}

import type { NextFunction, Request, Response } from 'express';
import { CORRELATION_ID_HEADER, formatStructuredLog } from '@shipde/config';
import type { ApiMetrics } from './api-metrics';

/** Label used when no route matched (404s, rejected bodies): never the raw URL. */
export const UNMATCHED_ROUTE = 'unmatched';

/**
 * The route template that served the request (`/orders/:id`), never the concrete path, so ids,
 * tracking codes and query strings stay out of logs and metric labels.
 */
export function routeTemplate(req: Request): string {
  const routePath = (req as Request & { route?: { path?: unknown } }).route?.path;
  // Nest registers every controller route on the application router with its full path, so the
  // route path alone is the template; baseUrl is not read because it reflects middleware mounts.
  if (typeof routePath !== 'string' || routePath.length === 0) return UNMATCHED_ROUTE;
  return routePath;
}

export interface AccessLogEntry {
  method: string;
  route: string;
  status: number;
  duration_ms: number;
  correlationId?: string;
}

/** One JSON access-log line through the shared redacting formatter. No body, query, IP or user. */
export function formatAccessLog(entry: AccessLogEntry): string {
  return formatStructuredLog({
    level: entry.status >= 500 ? 'error' : entry.status >= 400 ? 'warn' : 'info',
    service: 'api',
    message: 'http_request',
    correlationId: entry.correlationId,
    metadata: {
      method: entry.method,
      route: entry.route,
      status: entry.status,
      duration_ms: entry.duration_ms,
    },
  });
}

/**
 * Health probes run every 2 s from Caddy; their successful answers are counted in metrics but not
 * logged. A failing probe (5xx) is still logged.
 */
export function shouldLog(route: string, status: number): boolean {
  if (status >= 500) return true;
  return !route.startsWith('/health');
}

export type AccessLogSink = (line: string) => void;

/**
 * Express middleware: on `finish` it records HTTP RED metrics and writes one access-log line.
 * The correlation id is read from the response header the correlation middleware sets, so the
 * order in which Nest applies the two middlewares does not matter.
 */
export function createAccessLogMiddleware(
  metrics: Pick<ApiMetrics, 'httpRequests' | 'httpDuration'>,
  sink: AccessLogSink = (line) => console.log(line)
) {
  return function accessLog(req: Request, res: Response, next: NextFunction): void {
    const started = process.hrtime.bigint();
    let done = false;
    const record = () => {
      if (done) return;
      done = true;
      const seconds = Number(process.hrtime.bigint() - started) / 1e9;
      const route = routeTemplate(req);
      const method = req.method;
      const status = res.statusCode;
      metrics.httpRequests.inc({ method, route, status: String(status) });
      metrics.httpDuration.observe({ method, route }, seconds);
      if (!shouldLog(route, status)) return;
      const header = res.getHeader(CORRELATION_ID_HEADER);
      sink(
        formatAccessLog({
          method,
          route,
          status,
          duration_ms: Math.round(seconds * 1000 * 1000) / 1000,
          correlationId: typeof header === 'string' ? header : undefined,
        })
      );
    };
    res.once('finish', record);
    // A client that disconnects before the response ends still produces one line.
    res.once('close', record);
    next();
  };
}

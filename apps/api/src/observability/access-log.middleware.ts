import { METHODS } from 'node:http';
import type { NextFunction, Request, Response } from 'express';
import { CORRELATION_ID_HEADER, formatStructuredLog } from '@shipde/config';
import { WEBHOOK_PATH } from '../carrier-webhooks/webhook-body-reader';
import type { ApiMetrics } from './api-metrics';
import { requestLogContext } from './request-log-context';

const httpMethods = new Set(METHODS);

export function shouldLog(route: string, status: number): boolean {
  return status >= 500 || (route !== '/health/live' && route !== '/health/ready');
}

export function createAccessLogMiddleware(
  metrics: ApiMetrics,
  sink = (line: string) => console.log(line)
) {
  return (req: Request & { correlationId?: string }, res: Response, next: NextFunction): void => {
    const started = process.hrtime.bigint();
    const method = httpMethods.has(req.method) ? req.method : 'OTHER';
    const webhook = method === 'POST' && WEBHOOK_PATH.test(req.path);
    if (webhook) metrics.webhooksInFlight++;
    const record = () => {
      res.off('finish', record);
      res.off('close', record);
      if (webhook) metrics.webhooksInFlight--;
      const header = res.getHeader(CORRELATION_ID_HEADER);
      const { route, correlationId, merchantId } = requestLogContext(
        req,
        typeof header === 'string' ? header : (req.correlationId ?? '')
      );
      const seconds = Number(process.hrtime.bigint() - started) / 1e9;
      const status = res.writableFinished ? res.statusCode : 499;
      const labels = { method, route, status_class: `${Math.floor(status / 100)}xx` };
      metrics.httpRequests.inc(labels);
      metrics.httpDuration.observe(labels, seconds);
      if (shouldLog(route, status)) {
        sink(
          formatStructuredLog({
            level: status >= 500 ? 'error' : status >= 400 ? 'warn' : 'info',
            service: 'api',
            message: 'http_request',
            correlationId,
            metadata: {
              method,
              route,
              status,
              duration_ms: Math.round(seconds * 1e6) / 1000,
              merchantId,
            },
          })
        );
      }
    };
    res.once('finish', record);
    res.once('close', record);
    next();
  };
}

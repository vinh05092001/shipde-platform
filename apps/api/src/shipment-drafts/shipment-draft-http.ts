import type { IncomingMessage, ServerResponse } from 'node:http';
import { CORRELATION_ID_HEADER, normalizeCorrelationId } from '@shipde/config';

type CorrelatedRequest = IncomingMessage & { correlationId?: string };

/** The request's correlation ID (middleware value, else a valid header, else a new one), echoed in the header. */
export function correlationOf(req: CorrelatedRequest, res: ServerResponse): string {
  const raw = req.headers[CORRELATION_ID_HEADER];
  const id = normalizeCorrelationId(req.correlationId ?? (Array.isArray(raw) ? raw[0] : raw));
  if (!res.headersSent) res.setHeader(CORRELATION_ID_HEADER, id);
  return id;
}

/**
 * Writes a JSON body with `res.end`, so Express computes no ETag and a conditional GET can never turn
 * into a 304; drafts are private working data and are never cached (D8).
 */
export function sendJson(res: ServerResponse, status: number, body: unknown): void {
  if (res.headersSent) return void res.end();
  res.statusCode = status;
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify(body));
}

export function sendError(
  req: CorrelatedRequest,
  res: ServerResponse,
  status: number,
  error: Record<string, unknown>
): void {
  sendJson(res, status, { error, meta: { correlation_id: correlationOf(req, res) } });
}

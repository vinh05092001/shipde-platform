import type { IncomingMessage, ServerResponse } from 'node:http';
import { CORRELATION_ID_HEADER, normalizeCorrelationId } from '@shipde/config';
import { isJsonMediaType } from './webhook-body-reader';

/** The two webhook-secret commands as Express matches them: case-insensitive, optional trailing slash. */
const WEBHOOK_SECRET_PATH =
  /^((?:[a-z][a-z\d+.-]*:\/\/[^/?#]*)?\/api\/v1\/carrier-accounts\/)([^/?#]+)(\/webhook-secret\/(reveal|rotate)\/?(?:[?#].*)?)$/i;

/** Rotate accepts `{ overlap_seconds?: number }`; 4 KiB is ample while bounding memory. */
export const WEBHOOK_SECRET_BODY_LIMIT = 4 * 1024;
const UTF8 = new TextDecoder('utf-8', { fatal: true });

export type WebhookSecretBodyError =
  | 'BODY_NOT_ALLOWED'
  | 'INVALID_JSON'
  | 'INVALID_MEDIA_TYPE'
  | 'UNSUPPORTED_ENCODING';

export type WebhookSecretRequest = IncomingMessage & {
  body?: unknown;
  _body?: boolean;
  path?: string;
  webhookSecretBodyError?: WebhookSecretBodyError;
};

function decodable(segment: string): boolean {
  try {
    decodeURIComponent(segment);
    return true;
  } catch {
    return false;
  }
}

/** Rewrites an undecodable `:id` segment to `invalid` so auth guards still run before 400. */
export function rewriteWebhookSecretPath(url: string): string {
  const match = WEBHOOK_SECRET_PATH.exec(url);
  if (!match) return url;
  return decodable(match[2]) ? url : `${match[1]}invalid${match[3]}`;
}

function rejectTooLarge(req: WebhookSecretRequest, res: ServerResponse) {
  const raw = req.headers[CORRELATION_ID_HEADER];
  const correlationId = normalizeCorrelationId(Array.isArray(raw) ? raw[0] : raw);
  const body = JSON.stringify({
    error: {
      code: 'PAYLOAD_TOO_LARGE',
      message: 'Nội dung yêu cầu vượt quá giới hạn cho phép',
      retryable: false,
      fields: [{ field: 'body', code: 'TOO_LONG' }],
    },
    meta: { correlation_id: correlationId },
  });
  res.writeHead(413, {
    [CORRELATION_ID_HEADER]: correlationId,
    'Cache-Control': 'private, no-store',
    Pragma: 'no-cache',
    'Content-Type': 'application/json; charset=utf-8',
  });
  res.end(body);
}

/**
 * Route-scoped body reader for POST /api/v1/carrier-accounts/:id/webhook-secret/{reveal,rotate}
 * (FEAT-TRK-01 A2b D11). Runs before the global JSON parser:
 * - Rewrites undecodable `:id` so SessionGuard/PermissionsGuard still execute first.
 * - Rejects bodies over 4 KiB immediately with canonical 413 `private, no-store`.
 * - Records encoding/media-type/JSON/body-not-allowed errors for the service to answer after
 *   live owner and fresh-MFA authorization so unauthenticated/unauthorized callers always receive
 *   401/403 first.
 */
export function registerWebhookSecretBodyParser(app: { use: (...args: any[]) => unknown }): void {
  app.use(function carrierWebhookSecretBodyParser(
    req: WebhookSecretRequest,
    res: ServerResponse,
    next: () => void
  ) {
    if (req.url) req.url = rewriteWebhookSecretPath(req.url);
    const pathname = req.path ?? (req.url ?? '').split('?')[0];
    const match = req.method === 'POST' ? WEBHOOK_SECRET_PATH.exec(pathname) : null;
    if (!match) return next();
    const action = match[4].toLowerCase() as 'reveal' | 'rotate';
    req._body = true;

    if (Number(req.headers['content-length']) > WEBHOOK_SECRET_BODY_LIMIT) {
      req.resume();
      return rejectTooLarge(req, res);
    }

    const chunks: Buffer[] = [];
    let size = 0;
    let done = false;
    req.on('data', (chunk: Buffer) => {
      if (done) return;
      size += chunk.length;
      if (size <= WEBHOOK_SECRET_BODY_LIMIT) return void chunks.push(chunk);
      done = true;
      chunks.length = 0;
      req.resume();
      rejectTooLarge(req, res);
    });
    req.on('end', () => {
      if (done) return;
      done = true;
      const raw = Buffer.concat(chunks);
      if (req.headers['content-encoding'] !== undefined) {
        req.webhookSecretBodyError = 'UNSUPPORTED_ENCODING';
        return next();
      }
      if (action === 'reveal') {
        if (raw.length > 0) {
          req.webhookSecretBodyError = 'BODY_NOT_ALLOWED';
        } else {
          req.body = undefined;
        }
        return next();
      }
      // Rotate accepts an empty body (defaults overlap_seconds) or a UTF-8 JSON object.
      if (raw.length === 0) {
        req.body = {};
        return next();
      }
      if (!isJsonMediaType(req.headers['content-type'])) {
        req.webhookSecretBodyError = 'INVALID_MEDIA_TYPE';
        return next();
      }
      try {
        req.body = JSON.parse(UTF8.decode(raw));
      } catch {
        req.webhookSecretBodyError = 'INVALID_JSON';
      }
      next();
    });
    req.on('error', () => {
      if (done) return;
      done = true;
      req.webhookSecretBodyError = 'INVALID_JSON';
      next();
    });
  });
}

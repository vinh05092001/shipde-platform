import type { IncomingMessage, ServerResponse } from 'node:http';
import { CORRELATION_ID_HEADER, normalizeCorrelationId } from '@shipde/config';
import { commandText } from '../admin-jobs/outbox-command-body';

/** The publish route as Express matches it: case-insensitive, optional trailing slash. */
const PUBLISH_PATH = /^\/api\/v1\/admin\/tracking-status-mappings\/versions\/?$/i;
/** 500 entries of 100 code points fit even fully \u-escaped (12 bytes per code point) (D10). */
export const PUBLISH_BODY_LIMIT = 1024 * 1024;
const DECIMAL = /^[0-9]+$/;

/** The raw body text, or null when it is not UTF-8 `application/json` (D10). */
export type PublishBodyRequest = IncomingMessage & { mappingPublish?: string | null };

function tooLarge(req: PublishBodyRequest, res: ServerResponse): void {
  const raw = req.headers[CORRELATION_ID_HEADER];
  const correlationId = normalizeCorrelationId(Array.isArray(raw) ? raw[0] : raw);
  res.writeHead(413, {
    [CORRELATION_ID_HEADER]: correlationId,
    'Cache-Control': 'private, no-store',
    'Content-Type': 'application/json; charset=utf-8',
  });
  res.end(
    JSON.stringify({
      error: {
        code: 'PAYLOAD_TOO_LARGE',
        message: 'Nội dung yêu cầu quá lớn',
        retryable: false,
        fields: [{ field: 'body', code: 'TOO_LONG', message: 'Rút gọn nội dung yêu cầu' }],
      },
      meta: { correlation_id: correlationId },
    })
  );
}

/** Whether this request is the publish command (POST on the versions path). */
export function isPublishRequest(method: string | undefined, url: string | undefined): boolean {
  const pathname = (url ?? '').replace(/^[a-z][a-z\d+.-]*:\/\/[^/?#]*/i, '').split('?')[0];
  return method === 'POST' && PUBLISH_PATH.test(pathname);
}

/**
 * D10: route-scoped reader for the publish command, registered in `applyBodyParsers` before the
 * global JSON parser. It only reads the text (an oversized body gets the canonical 413) and marks
 * the request read; the service parses and validates it after authorization.
 */
export function registerStatusMappingPublishBodyReader(app: {
  use: (...args: any[]) => unknown;
}): void {
  app.use(function statusMappingPublishBodyReader(
    req: PublishBodyRequest,
    res: ServerResponse,
    next: () => void
  ) {
    if (!isPublishRequest(req.method, req.url)) return next();
    const length = req.headers['content-length'];
    if (length !== undefined && DECIMAL.test(length) && Number(length) > PUBLISH_BODY_LIMIT) {
      req.resume();
      return tooLarge(req, res);
    }
    const chunks: Buffer[] = [];
    let size = 0;
    let done = false;
    const finish = (text: string | null) => {
      if (done) return;
      done = true;
      // Marked read, so the global JSON parser leaves this request alone.
      (req as PublishBodyRequest & { _body?: boolean })._body = true;
      req.mappingPublish = text;
      next();
    };
    req.on('data', (chunk: Buffer) => {
      if (done) return;
      size += chunk.length;
      if (size <= PUBLISH_BODY_LIMIT) return void chunks.push(chunk);
      done = true;
      chunks.length = 0;
      req.resume();
      tooLarge(req, res);
    });
    req.on('end', () => finish(commandText(req.headers['content-type'], Buffer.concat(chunks))));
    req.on('error', () => finish(null));
  });
}

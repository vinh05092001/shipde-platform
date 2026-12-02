import type { IncomingMessage, ServerResponse } from 'node:http';
import { CORRELATION_ID_HEADER, normalizeCorrelationId } from '@shipde/config';
import { uploadBodyLimit } from '../attachments/attachments.dto';

/** The register route as Express matches it: case-insensitive, optional trailing slash. */
const REGISTER_PATH = /^\/api\/v1\/rate-contract-documents\/?$/i;

type BodyRequest = IncomingMessage & { body?: unknown; path?: string };

function reject(req: BodyRequest, res: ServerResponse, status: 400 | 413) {
  const raw = req.headers[CORRELATION_ID_HEADER];
  const correlationId = normalizeCorrelationId(Array.isArray(raw) ? raw[0] : raw);
  // The submitted text is never echoed: the parser's own message can quote it (D7).
  const body = JSON.stringify({
    error: {
      code: status === 413 ? 'PAYLOAD_TOO_LARGE' : 'VALIDATION_ERROR',
      message: 'Nội dung yêu cầu không hợp lệ',
      retryable: false,
      fields: [{ field: 'body', code: status === 413 ? 'TOO_LONG' : 'INVALID_JSON' }],
    },
    meta: { correlation_id: correlationId },
  });
  res.writeHead(status, {
    [CORRELATION_ID_HEADER]: correlationId,
    'Content-Type': 'application/json; charset=utf-8',
  });
  res.end(body);
}

/**
 * Route-scoped JSON reader for contract registration (FEAT-RATE-01 D8). Malformed or oversized
 * bodies fail before the controller filter and correlation middleware run, so this reader answers
 * them with the canonical envelope itself. Register it before the global JSON parser: it consumes
 * the request, so the global parser skips it. Other media types fall through to the controller's
 * canonical `body` field error.
 */
export function registerRateContractBodyParser(
  app: { use: (...args: any[]) => unknown },
  maxAttachmentBytes: number
): void {
  const limit = uploadBodyLimit(maxAttachmentBytes);
  // A distinct name keeps Nest from treating its global `jsonParser` as already registered.
  app.use(function rateContractJsonParser(req: BodyRequest, res: ServerResponse, next: () => void) {
    const pathname = req.path ?? (req.url ?? '').split('?')[0];
    if (req.method !== 'POST' || !REGISTER_PATH.test(pathname)) return next();
    if (!/^application\/json\b/i.test(String(req.headers['content-type'] ?? ''))) return next();
    if (Number(req.headers['content-length']) > limit) {
      req.resume();
      return reject(req, res, 413);
    }
    const chunks: Buffer[] = [];
    let size = 0;
    let done = false;
    req.on('data', (chunk: Buffer) => {
      if (done) return;
      size += chunk.length;
      if (size <= limit) return void chunks.push(chunk);
      done = true;
      chunks.length = 0;
      reject(req, res, 413);
    });
    req.on('end', () => {
      if (done) return;
      done = true;
      try {
        const text = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks));
        req.body = JSON.parse(text);
      } catch {
        return reject(req, res, 400);
      }
      next();
    });
    req.on('error', () => {
      if (!done) {
        done = true;
        reject(req, res, 400);
      }
    });
  });
}

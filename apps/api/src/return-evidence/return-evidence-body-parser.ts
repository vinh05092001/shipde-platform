import type { IncomingMessage, ServerResponse } from 'node:http';
import { CORRELATION_ID_HEADER, normalizeCorrelationId } from '@shipde/config';
import { uploadBodyLimit } from '../attachments/attachments.dto';
import { parseStatementBody } from '../carrier-statements/statement-body-parser';

/** The capture route as Express matches it: case-insensitive, optional trailing slash. */
const CAPTURE_PATH = /^(\/api\/v1\/returns\/)([^/?#]+)(\/direct-evidence\/?)$/i;
/** Decodes cleanly and is not a UUID, so the service answers its canonical 404 (D6). */
const UNKNOWN = 'invalid';

type BodyRequest = IncomingMessage & { body?: unknown; path?: string };

function decodable(segment: string): boolean {
  try {
    decodeURIComponent(segment);
    return true;
  } catch {
    return false;
  }
}

function reject(req: BodyRequest, res: ServerResponse, status: 400 | 413) {
  const header = req.headers[CORRELATION_ID_HEADER];
  const correlationId = normalizeCorrelationId(Array.isArray(header) ? header[0] : header);
  const tooLarge = status === 413;
  const body = JSON.stringify({
    error: {
      code: tooLarge ? 'PAYLOAD_TOO_LARGE' : 'VALIDATION_ERROR',
      message: 'Nội dung yêu cầu không hợp lệ',
      retryable: false,
      fields: [{ field: 'body', code: tooLarge ? 'TOO_LONG' : 'INVALID_JSON' }],
    },
    meta: { correlation_id: correlationId },
  });
  res.writeHead(status, {
    [CORRELATION_ID_HEADER]: correlationId,
    'Cache-Control': 'private, no-store',
    'Content-Type': 'application/json; charset=utf-8',
  });
  res.end(body);
}

/**
 * Route-scoped reader for `POST /api/v1/returns/{return_id}/direct-evidence` (FEAT-RET-04 D6),
 * registered in `applyBodyParsers` before the global JSON parser. An undecodable id (`%FF`)
 * becomes a fixed unknown id, so the guards answer first and then the canonical 404; malformed,
 * duplicate-key or oversized JSON gets the canonical envelope. On the A2 `GET` list that id
 * rewrite is all it does; a GET body is never read (D8).
 */
export function registerReturnEvidenceBodyParser(
  app: { use: (...args: any[]) => unknown },
  maxAttachmentBytes: number
): void {
  const limit = uploadBodyLimit(maxAttachmentBytes);
  app.use(function returnEvidenceParser(req: BodyRequest, res: ServerResponse, next: () => void) {
    // Match the pathname Express routes on, so an absolute-form target cannot skip this reader.
    const url = req.url ?? '';
    const match = CAPTURE_PATH.exec(req.path ?? url.split('?')[0]);
    const read = req.method === 'GET' || req.method === 'HEAD';
    if (!match || (req.method !== 'POST' && !read)) return next();
    if (!decodable(match[2])) {
      // Rebuild the target in origin form, so no scheme://authority prefix can keep the raw id.
      const queryAt = url.indexOf('?');
      req.url = `${match[1]}${UNKNOWN}${match[3]}${queryAt < 0 ? '' : url.slice(queryAt)}`;
    }
    if (read) return next();
    // Content-Length is a decimal count ("00" is an empty body); Node rejects other forms itself.
    const declared = req.headers['content-length'];
    if (declared !== undefined && /^[0-9]+$/.test(declared) && Number(declared) > limit) {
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
        req.body = parseStatementBody(req.headers['content-type'], Buffer.concat(chunks));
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

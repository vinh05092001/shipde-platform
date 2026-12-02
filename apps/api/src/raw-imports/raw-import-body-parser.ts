import type { IncomingMessage } from 'node:http';
import type { Response } from 'express';
import { CORRELATION_ID_HEADER, normalizeCorrelationId, type AppConfig } from '@shipde/config';

/** The upload route as Express matches it: case-insensitive, optional trailing slash. */
const UPLOAD_PATH = /^\/api\/v1\/raw-imports\/?$/i;

type Next = () => void;
/** Express's request: `path` is the pathname it routes on, also for an absolute-form target. */
type UploadRequest = IncomingMessage & { body?: unknown; path?: string };

const TOO_LARGE = [413, 'FILE_TOO_LARGE', 'Dung lượng tệp vượt quá giới hạn'] as const;
const UNREADABLE = [400, 'VALIDATION_ERROR', 'Không đọc được nội dung tệp'] as const;

/** Exactly `application/octet-stream` without parameters; `+json` or other suffixes are not it. */
export function isOctetStream(contentType: string | undefined): boolean {
  return (
    contentType !== undefined &&
    contentType.replace(/^[ \t]+|[ \t]+$/g, '').toLowerCase() === 'application/octet-stream'
  );
}

/** Parser rejections use the canonical envelope with the request correlation ID. */
function reject(
  req: UploadRequest,
  res: Response,
  [status, code, message]: typeof TOO_LARGE | typeof UNREADABLE
) {
  if (res.headersSent) return;
  const raw = req.headers[CORRELATION_ID_HEADER];
  const correlationId = normalizeCorrelationId(Array.isArray(raw) ? raw[0] : raw);
  res.setHeader(CORRELATION_ID_HEADER, correlationId);
  res.status(status).json({
    error: { code, message, retryable: false },
    meta: { correlation_id: correlationId },
  });
}

/**
 * FEAT-IMP-01 D2: route-scoped reader for `POST /api/v1/raw-imports`, capped at
 * MAX_IMPORT_FILE_SIZE_BYTES. Register before the global JSON parser and `app.init()`: it consumes
 * every body on that route, so the global parser skips it. An exact `application/octet-stream`
 * body becomes a Buffer; any other body is drained and left unset, so the controller answers the
 * canonical 415 after authentication. Every other route and method passes through untouched.
 */
export function registerRawImportUploadParser(
  app: { use: (...args: any[]) => unknown },
  config: Pick<AppConfig, 'MAX_IMPORT_FILE_SIZE_BYTES'>
): void {
  const limit = config.MAX_IMPORT_FILE_SIZE_BYTES || 10 * 1024 * 1024;
  app.use(function rawImportUploadParser(req: UploadRequest, res: Response, next: Next) {
    const pathname = req.path ?? (req.url ?? '').split('?')[0];
    if (req.method !== 'POST' || !UPLOAD_PATH.test(pathname)) return next();
    const keep = isOctetStream(req.headers['content-type']);
    if (Number(req.headers['content-length']) > limit) {
      req.resume();
      return reject(req, res, TOO_LARGE);
    }
    const chunks: Buffer[] = [];
    let size = 0;
    let done = false;
    req.on('data', (chunk: Buffer) => {
      if (done) return;
      size += chunk.length;
      if (size > limit) {
        done = true;
        chunks.length = 0;
        return reject(req, res, TOO_LARGE);
      }
      if (keep) chunks.push(chunk);
    });
    req.on('end', () => {
      if (done) return;
      done = true;
      req.body = keep ? Buffer.concat(chunks) : undefined;
      next();
    });
    req.on('error', () => {
      if (done) return;
      done = true;
      reject(req, res, UNREADABLE);
    });
  });
}

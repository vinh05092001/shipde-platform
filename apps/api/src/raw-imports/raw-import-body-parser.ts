import type { IncomingMessage } from 'node:http';
import type { Response } from 'express';
import { CORRELATION_ID_HEADER, normalizeCorrelationId, type AppConfig } from '@shipde/config';

export const RAW_IMPORT_UPLOAD_PATH = '/api/v1/raw-imports';

type Next = () => void;
type UploadRequest = IncomingMessage & { body?: unknown };

const TOO_LARGE = [413, 'FILE_TOO_LARGE', 'Dung lượng tệp vượt quá giới hạn'] as const;
const UNREADABLE = [400, 'VALIDATION_ERROR', 'Không đọc được nội dung tệp'] as const;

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
 * FEAT-IMP-01 D2: reads an application/octet-stream body into a Buffer for exactly
 * `POST /api/v1/raw-imports`, capped at MAX_IMPORT_FILE_SIZE_BYTES. Call before `app.init()`.
 * Any other route, method or content type passes through untouched.
 */
export function registerRawImportUploadParser(
  app: { use: (...args: any[]) => unknown },
  config: Pick<AppConfig, 'MAX_IMPORT_FILE_SIZE_BYTES'>
): void {
  const limit = config.MAX_IMPORT_FILE_SIZE_BYTES || 10 * 1024 * 1024;
  app.use(function rawImportUploadParser(req: UploadRequest, res: Response, next: Next) {
    const path = (req.url ?? '').split('?')[0];
    if (
      req.method !== 'POST' ||
      path !== RAW_IMPORT_UPLOAD_PATH ||
      !/^application\/octet-stream\b/i.test(String(req.headers['content-type'] ?? ''))
    ) {
      return next();
    }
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
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (done) return;
      done = true;
      req.body = Buffer.concat(chunks);
      next();
    });
    req.on('error', () => {
      if (done) return;
      done = true;
      reject(req, res, UNREADABLE);
    });
  });
}

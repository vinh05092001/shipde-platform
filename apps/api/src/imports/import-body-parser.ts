import type { IncomingMessage } from 'node:http';
import type { Response } from 'express';
import { CORRELATION_ID_HEADER, normalizeCorrelationId, type AppConfig } from '@shipde/config';

export const IMPORT_UPLOAD_PATHS = ['/api/v1/imports/upload', '/imports/upload'];
const JSON_ENVELOPE_BYTES = 64 * 1024;

type Next = (err?: unknown) => void;
type UploadRequest = IncomingMessage & { body?: unknown };

/** Largest JSON body for a base64-encoded file at the configured decoded-byte limit. */
export function importUploadBodyLimit(config: Pick<AppConfig, 'MAX_IMPORT_FILE_SIZE_BYTES'>) {
  const maxFileBytes = config.MAX_IMPORT_FILE_SIZE_BYTES || 10 * 1024 * 1024;
  return Math.ceil(maxFileBytes / 3) * 4 + JSON_ENVELOPE_BYTES;
}

function rejectBody(req: UploadRequest, res: Response, status: 400 | 413) {
  const raw = req.headers[CORRELATION_ID_HEADER];
  const correlationId = normalizeCorrelationId(Array.isArray(raw) ? raw[0] : raw);
  const tooLarge = status === 413;
  res.setHeader(CORRELATION_ID_HEADER, correlationId);
  res.status(status).json({
    error: {
      code: tooLarge ? 'FILE_TOO_LARGE' : 'VALIDATION_ERROR',
      message: tooLarge ? 'Dung lượng yêu cầu vượt quá giới hạn' : 'Nội dung JSON không hợp lệ',
      retryable: false,
    },
    meta: { correlation_id: correlationId },
  });
}

/**
 * Registers a bounded JSON body reader for the upload route only. Call it before
 * `app.init()`/`app.listen()`: the request is consumed first, so Nest's global 100 KiB
 * JSON parser skips it. The checksum validator still enforces the decoded-byte limit.
 */
export function registerImportUploadParser(
  app: { use: (...args: any[]) => unknown },
  config: Pick<AppConfig, 'MAX_IMPORT_FILE_SIZE_BYTES'>
): void {
  registerJsonUploadParser(app, IMPORT_UPLOAD_PATHS, importUploadBodyLimit(config));
}

/**
 * The same bounded reader for any JSON upload route (FEAT-COM-04 imports, FEAT-COM-06
 * attachments), so a malformed or oversized body gets the canonical envelope with
 * meta.correlation_id instead of the framework's default parser error.
 */
export function registerJsonUploadParser(
  app: { use: (...args: any[]) => unknown },
  paths: string[],
  limit: number
): void {
  // A distinct name keeps Nest from treating its global `jsonParser` as already registered.
  app.use(paths, function importUploadJsonParser(req: UploadRequest, res: Response, next: Next) {
    if (!/^application\/json\b/i.test(String(req.headers['content-type'] ?? ''))) return next();
    if (Number(req.headers['content-length']) > limit) {
      req.resume();
      return rejectBody(req, res, 413);
    }
    const chunks: Buffer[] = [];
    let size = 0;
    let done = false;
    const finish = (err?: unknown) => {
      if (!done) {
        done = true;
        next(err);
      }
    };
    req.on('data', (chunk: Buffer) => {
      if (done) return;
      size += chunk.length;
      if (size > limit) {
        chunks.length = 0;
        done = true;
        return rejectBody(req, res, 413);
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (done) return;
      try {
        req.body = size ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
      } catch {
        done = true;
        return rejectBody(req, res, 400);
      }
      finish();
    });
    req.on('error', finish);
  });
}

import type { IncomingMessage } from 'node:http';
import type { AppConfig } from '@shipde/config';

export const IMPORT_UPLOAD_PATHS = ['/api/v1/imports/upload', '/imports/upload'];
const JSON_ENVELOPE_BYTES = 64 * 1024;

type Next = (err?: unknown) => void;
type UploadRequest = IncomingMessage & { body?: unknown };

/** Largest JSON body for a base64-encoded file at the configured decoded-byte limit. */
export function importUploadBodyLimit(config: Pick<AppConfig, 'MAX_IMPORT_FILE_SIZE_BYTES'>) {
  const maxFileBytes = config.MAX_IMPORT_FILE_SIZE_BYTES || 10 * 1024 * 1024;
  return Math.ceil(maxFileBytes / 3) * 4 + JSON_ENVELOPE_BYTES;
}

function httpError(status: number, message: string) {
  return Object.assign(new Error(message), { status, expose: true });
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
  const limit = importUploadBodyLimit(config);
  // A distinct name keeps Nest from treating its global `jsonParser` as already registered.
  app.use(
    IMPORT_UPLOAD_PATHS,
    function importUploadJsonParser(req: UploadRequest, _res: unknown, next: Next) {
      if (!/^application\/json\b/i.test(String(req.headers['content-type'] ?? ''))) return next();
      if (Number(req.headers['content-length']) > limit) {
        return next(httpError(413, 'request entity too large'));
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
        size += chunk.length;
        if (size > limit) {
          chunks.length = 0;
          return finish(httpError(413, 'request entity too large'));
        }
        if (!done) chunks.push(chunk);
      });
      req.on('end', () => {
        if (done) return;
        try {
          req.body = size ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
          finish();
        } catch {
          finish(httpError(400, 'invalid JSON body'));
        }
      });
      req.on('error', finish);
    }
  );
}

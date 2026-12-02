import type { IncomingMessage } from 'node:http';
import type { Socket } from 'node:net';
import type { Response } from 'express';
import { CORRELATION_ID_HEADER, normalizeCorrelationId, type AppConfig } from '@shipde/config';

/** The upload route as Express matches it: case-insensitive, optional trailing slash. */
const UPLOAD_PATH = /^\/api\/v1\/raw-imports\/?$/i;

type Next = () => void;
/** Express's request: `path` is the pathname it routes on, also for an absolute-form target. */
type UploadRequest = IncomingMessage & { body?: unknown; path?: string };

const TOO_LARGE = [413, 'FILE_TOO_LARGE', 'Dung lượng tệp vượt quá giới hạn'] as const;
/** How long a rejected client may keep sending (discarded) before its socket is destroyed. */
const LINGER_MS = 2000;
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
 * Destroys the socket LINGER_MS after the size violation was detected, however long the response
 * waits behind an earlier pipelined one. A timer firing early is re-armed for the remainder.
 */
function armLingerDeadline(socket: Socket) {
  const deadline = Date.now() + LINGER_MS;
  let timer: NodeJS.Timeout;
  const check = () => {
    const remaining = deadline - Date.now();
    if (remaining > 0) timer = setTimeout(check, remaining).unref();
    else socket.destroy();
  };
  timer = setTimeout(check, LINGER_MS).unref();
  socket.once('close', () => clearTimeout(timer));
}

/**
 * Over the cap: stop buffering, answer the canonical 413 with `Connection: close`, then close
 * lingeringly. Node would destroy the socket right after the response; with the client still
 * sending, that reset can discard the 413 before the client reads it. Instead the socket is
 * half-closed (FIN after the response), late input is discarded unbuffered, and the socket is
 * destroyed when the client closes or LINGER_MS after the violation at the latest, so no client
 * can keep streaming bytes after the rejection, even while the 413 is queued.
 */
function rejectTooLarge(req: UploadRequest, res: Response) {
  req.removeAllListeners('data');
  req.unpipe();
  req.resume();
  const socket = req.socket as Socket | undefined;
  if (socket && !socket.destroyed) armLingerDeadline(socket);
  res.on('finish', () => {
    if (!socket || socket.destroyed) return;
    // Node's own `destroySoon` waits for the FIN to flush; keep the read side open instead.
    socket.removeListener('finish', socket.destroy);
    socket.end();
    socket.once('end', () => socket.destroy());
  });
  if (!res.headersSent) res.setHeader('Connection', 'close');
  reject(req, res, TOO_LARGE);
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
    if (Number(req.headers['content-length']) > limit) return rejectTooLarge(req, res);
    const chunks: Buffer[] = [];
    let size = 0;
    let done = false;
    req.on('data', (chunk: Buffer) => {
      if (done) return;
      size += chunk.length;
      if (size > limit) {
        done = true;
        chunks.length = 0;
        return rejectTooLarge(req, res);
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

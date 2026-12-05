import type { IncomingMessage, ServerResponse } from 'node:http';
import { CanonicalApiException } from '../auth/auth.service';

export const SOURCE_ORDER_PROFILE_PATH = '/api/v1/imports/source-orders/profile';
/** A2 staging route (D9); read only on this exact path, never on a later sub-route. */
export const SOURCE_ORDER_STAGE_PATH = '/api/v1/imports/source-orders';
const UTF8_CHARSET = /^charset=(?:utf-8|"utf-8")$/i;
const UTF8 = new TextDecoder('utf-8', { fatal: true });
const DECIMAL = /^\d+$/;

type Problem = 'too_large' | 'not_csv' | 'not_utf8';
/**
 * What the reader leaves for the route: the exact bytes and their strict UTF-8 text, or the reason
 * the body cannot be read. The route answers the reason only after the session and access checks.
 */
export type CsvBody = { bytes: Buffer; text: string; problem?: undefined } | { problem: Problem };
type CsvRequest = IncomingMessage & { body?: unknown; _body?: boolean; sourceOrderCsv?: CsvBody };

const PROBLEMS: Record<Problem, { status: number; code: string; message: string }> = {
  too_large: {
    status: 413,
    code: 'PAYLOAD_TOO_LARGE',
    message: 'Tệp vượt quá dung lượng cho phép',
  },
  not_csv: {
    status: 415,
    code: 'UNSUPPORTED_MEDIA_TYPE',
    message: 'Nội dung phải là text/csv UTF-8 không nén',
  },
  not_utf8: { status: 400, code: 'VALIDATION_ERROR', message: 'Tệp phải được mã hoá UTF-8' },
};

/** The canonical error for a body the reader could not read; the submitted bytes are never echoed. */
export function csvBodyError(problem: Problem): CanonicalApiException {
  const { status, code, message } = PROBLEMS[problem];
  return new CanonicalApiException(status, code, message, false, undefined, [
    { field: 'content', code: problem.toUpperCase(), message },
  ]);
}

/** Exactly `text/csv`, optionally with one `charset=utf-8` parameter. */
export function isCsvMediaType(contentType: unknown): boolean {
  if (typeof contentType !== 'string') return false;
  const [type, ...params] = contentType.split(';').map((p) => p.replace(/^[ 	]+|[ 	]+$/g, ''));
  if (type.toLowerCase() !== 'text/csv' || params.length > 1) return false;
  return params.every((param) => UTF8_CHARSET.test(param));
}

/**
 * Route-scoped reader for the source-order profile (D7) and staging (D9) routes. Registered before the global JSON parser,
 * it consumes every body sent on the path and calls the route only once that body has fully arrived,
 * so the global parsers (which skip only a finished request) never read one. It
 * never answers itself: an oversized, non-CSV, compressed or non-UTF-8 body is recorded as a problem
 * and passed on, so the session, permission and shop checks answer first (D2). The decimal
 * Content-Length is checked before reading; the streamed size is checked again while reading, and an
 * oversized body is drained without being kept. The route runs only after the whole body has arrived.
 */
export function registerSourceOrderProfileReader(
  app: { use: (...args: any[]) => unknown },
  maxFileBytes: number
): void {
  const reader = csvReader(maxFileBytes);
  // Mounted on a prefix, the request URL is the rest of the path: the staging path is read only
  // when nothing follows it but a query, so later sub-routes keep their own parsers.
  app.use(SOURCE_ORDER_STAGE_PATH, (req: CsvRequest, res: ServerResponse, next: () => void) =>
    /^\/?(?:\?|$)/.test(req.url ?? '') ? reader(req, res, next) : next()
  );
  app.use(SOURCE_ORDER_PROFILE_PATH, reader);
}

function csvReader(maxFileBytes: number) {
  return function sourceOrderCsvReader(req: CsvRequest, _res: ServerResponse, next: () => void) {
    // Only POST is routed here; other methods fall through to the router's canonical 404.
    if (req.method !== 'POST') return next();
    req._body = true;
    req.body = {};
    const declared = req.headers['content-length'];
    const encoding = String(req.headers['content-encoding'] ?? 'identity').toLowerCase();
    // A problem known from the headers alone: the body is still drained, without being kept.
    let early: Problem | undefined;
    if (declared !== undefined && (!DECIMAL.test(declared) || Number(declared) > maxFileBytes))
      early = 'too_large';
    else if (encoding !== 'identity' || !isCsvMediaType(req.headers['content-type']))
      early = 'not_csv';
    const chunks: Buffer[] = [];
    let size = 0;
    let done = false;
    // `next` runs only once the whole body has arrived: body-parser 2 ignores `_body` and skips
    // only a finished request, so the global JSON parser must never see one still streaming.
    const finish = (read: CsvBody) => {
      if (done) return;
      done = true;
      chunks.length = 0;
      req.sourceOrderCsv = read;
      next();
    };
    req.on('data', (chunk: Buffer) => {
      if (done) return;
      // Streamed bytes are counted even for a body already refused by type, so an oversized
      // body is 413 whether it was declared or chunked (D7); nothing more is kept.
      size += chunk.length;
      if (early || size > maxFileBytes) chunks.length = 0;
      else chunks.push(chunk);
    });
    req.on('end', () => {
      if (early === 'too_large' || size > maxFileBytes) return finish({ problem: 'too_large' });
      if (early) return finish({ problem: early });
      const bytes = Buffer.concat(chunks);
      let text: string;
      try {
        text = UTF8.decode(bytes);
      } catch {
        return finish({ problem: 'not_utf8' });
      }
      finish({ bytes, text });
    });
    // An aborted upload has no complete body to read.
    req.on('error', () => finish({ problem: 'not_utf8' }));
  };
}

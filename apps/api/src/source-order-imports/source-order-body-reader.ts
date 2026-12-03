import type { IncomingMessage, ServerResponse } from 'node:http';
import { sendError } from '../shipment-drafts/shipment-draft-http';

export const SOURCE_ORDER_PROFILE_PATH = '/api/v1/imports/source-orders/profile';
const UTF8_CHARSET = /^charset=(?:utf-8|"utf-8")$/i;
const UTF8 = new TextDecoder('utf-8', { fatal: true });
const DECIMAL = /^\d+$/;

/** The raw CSV the profile reads, as exact bytes and their strict UTF-8 text. */
export type CsvBody = { bytes: Buffer; text: string };
type CsvRequest = IncomingMessage & { body?: unknown; sourceOrderCsv?: CsvBody };
type Problem = 'too_large' | 'not_csv' | 'not_utf8';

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

/** Exactly `text/csv`, optionally with one `charset=utf-8` parameter. */
export function isCsvMediaType(contentType: unknown): boolean {
  if (typeof contentType !== 'string') return false;
  const [type, ...params] = contentType.split(';').map((p) => p.replace(/^[ \t]+|[ \t]+$/g, ''));
  if (type.toLowerCase() !== 'text/csv' || params.length > 1) return false;
  return params.every((param) => UTF8_CHARSET.test(param));
}

function reject(req: CsvRequest, res: ServerResponse, problem: Problem) {
  req.resume();
  const { status, code, message } = PROBLEMS[problem];
  // The submitted bytes are never echoed.
  sendError(req, res, status, {
    code,
    message,
    retryable: false,
    fields: [{ field: 'content', code: problem.toUpperCase(), message }],
  });
}

/**
 * Route-scoped reader for the source-order profile (D7). Registered before the global JSON parser,
 * it consumes every body sent on the path, so that parser never sees one, and answers an oversized,
 * non-CSV, compressed or non-UTF-8 body in the canonical envelope. The decimal Content-Length is
 * checked before reading; the streamed size is checked again while reading.
 */
export function registerSourceOrderProfileReader(
  app: { use: (...args: any[]) => unknown },
  maxFileBytes: number
): void {
  app.use(
    SOURCE_ORDER_PROFILE_PATH,
    function sourceOrderCsvReader(req: CsvRequest, res: ServerResponse, next: () => void) {
      // Only POST is routed here; other methods fall through to the router's canonical 404.
      if (req.method !== 'POST') return next();
      const declared = req.headers['content-length'];
      if (declared !== undefined && (!DECIMAL.test(declared) || Number(declared) > maxFileBytes))
        return reject(req, res, 'too_large');
      const encoding = String(req.headers['content-encoding'] ?? 'identity').toLowerCase();
      if (encoding !== 'identity' || !isCsvMediaType(req.headers['content-type']))
        return reject(req, res, 'not_csv');
      const chunks: Buffer[] = [];
      let size = 0;
      let done = false;
      const fail = (problem: Problem) => {
        if (done) return;
        done = true;
        chunks.length = 0;
        reject(req, res, problem);
      };
      req.on('data', (chunk: Buffer) => {
        if (done) return;
        size += chunk.length;
        if (size > maxFileBytes) return fail('too_large');
        chunks.push(chunk);
      });
      req.on('end', () => {
        if (done) return;
        const bytes = Buffer.concat(chunks);
        let text: string;
        try {
          text = UTF8.decode(bytes);
        } catch {
          return fail('not_utf8');
        }
        done = true;
        req.sourceOrderCsv = { bytes, text };
        req.body = {};
        next();
      });
      req.on('error', () => fail('not_utf8'));
    }
  );
}

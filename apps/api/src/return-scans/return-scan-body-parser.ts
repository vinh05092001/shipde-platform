import type { IncomingMessage, ServerResponse } from 'node:http';
import { hasDuplicateKey } from '../carrier-address-mapping/mapping-snapshot';
import { isJsonMediaType } from '../shipment-drafts/shipment-draft-body-parser';
import { sendError } from '../shipment-drafts/shipment-draft-http';

export const RETURN_SCAN_PATH = '/api/v1/returns/scans';
/** A scan body is one waybill; 4 KiB is many times that. */
export const RETURN_SCAN_BODY_LIMIT = 4 * 1024;
const UTF8 = new TextDecoder('utf-8', { fatal: true });

type ScanRequest = IncomingMessage & { body?: unknown };
export type Problem = 'too_large' | 'invalid_json' | 'duplicate_key' | 'not_integer' | 'not_json';

const ERRORS: Record<Problem, { status: number; code: string; message: string }> = {
  too_large: { status: 413, code: 'PAYLOAD_TOO_LARGE', message: 'Nội dung yêu cầu quá lớn' },
  invalid_json: { status: 400, code: 'VALIDATION_ERROR', message: 'Nội dung JSON không hợp lệ' },
  duplicate_key: { status: 400, code: 'VALIDATION_ERROR', message: 'Một trường bị gửi hai lần' },
  not_integer: { status: 400, code: 'VALIDATION_ERROR', message: 'Số chỉ được là số nguyên' },
  not_json: {
    status: 415,
    code: 'UNSUPPORTED_MEDIA_TYPE',
    message: 'Nội dung phải là JSON UTF-8 không nén',
  },
};

function reject(req: ScanRequest, res: ServerResponse, problem: Problem) {
  req.resume();
  const { status, code, message } = ERRORS[problem];
  // The submitted text is never echoed.
  sendError(req, res, status, {
    code,
    message,
    retryable: false,
    fields: [{ field: 'body', code: problem.toUpperCase(), message }],
  });
}

/**
 * The declared length as a decimal (`00` is empty). `null` when absent, `NaN` when it is not a
 * plain decimal, so `0x10`, `1e3` or `+5` never pass as a size.
 */
export function declaredLength(value: string | undefined): number | null {
  if (value === undefined) return null;
  return /^\d{1,15}$/.test(value) ? Number.parseInt(value, 10) : Number.NaN;
}

/** A JSON number token at a given index (sticky). */
const NUMBER = /-?\d*(?:\.\d*)?(?:[eE][+-]?\d*)?/y;

/**
 * FEAT-RET-03 D2: true when the JSON text holds a number written with a fraction or an exponent.
 * JSON.parse turns `2.0` or `1e0` into an integer, so a count must be refused on its literal text.
 */
export function hasNonIntegerNumber(text: string): boolean {
  let inString = false;
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    if (inString) {
      if (char === '\\') i += 1;
      else if (char === '"') inString = false;
    } else if (char === '"') inString = true;
    else if (char === '-' || (char >= '0' && char <= '9')) {
      // A number token outside a string (`true`/`false` hold an `e` but are not numbers).
      NUMBER.lastIndex = i;
      const token = NUMBER.exec(text)?.[0] ?? char;
      if (/[.eE]/.test(token)) return true;
      i += Math.max(token.length, 1) - 1;
    }
  }
  return false;
}

/**
 * JSON.parse, refusing any object that repeats a key (the hidden first value is never validated) and
 * any non-integer number literal (FEAT-RET-03 D2).
 */
export function parseScanJson(
  bytes: Buffer
): { ok: true; value: unknown } | { ok: false; problem: Problem } {
  let text: string;
  let value: unknown;
  try {
    text = UTF8.decode(bytes);
    value = JSON.parse(text);
  } catch {
    return { ok: false, problem: 'invalid_json' };
  }
  if (hasDuplicateKey(text)) return { ok: false, problem: 'duplicate_key' };
  return hasNonIntegerNumber(text) ? { ok: false, problem: 'not_integer' } : { ok: true, value };
}

/**
 * Route-scoped reader for /returns/scans (D6). Registered before the global JSON parser, it consumes
 * every body sent on the path, so that parser never sees one, and answers an oversized, malformed,
 * duplicate-key, non-JSON or compressed body in the canonical envelope. Only POST keeps its body; a
 * body on any other method is drained unread. A request without a body continues untouched.
 */
export function registerReturnScanBodyParser(app: { use: (...args: any[]) => unknown }): void {
  app.use(
    RETURN_SCAN_PATH,
    function returnScanBodyParser(req: ScanRequest, res: ServerResponse, next: () => void) {
      const length = declaredLength(req.headers['content-length']);
      const chunked = req.headers['transfer-encoding'] !== undefined;
      if (!chunked && (length === null || length === 0)) return next();
      if (Number.isNaN(length)) return reject(req, res, 'invalid_json');
      if (length !== null && length > RETURN_SCAN_BODY_LIMIT) return reject(req, res, 'too_large');
      const post = req.method === 'POST';
      const encoding = String(req.headers['content-encoding'] ?? 'identity').toLowerCase();
      if (post && (encoding !== 'identity' || !isJsonMediaType(req.headers['content-type'])))
        return reject(req, res, 'not_json');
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
        if (size > RETURN_SCAN_BODY_LIMIT) return fail('too_large');
        if (post) chunks.push(chunk);
      });
      req.on('end', () => {
        if (done) return;
        if (post) {
          const parsed = parseScanJson(Buffer.concat(chunks));
          if (!parsed.ok) return fail(parsed.problem);
          req.body = parsed.value;
        }
        done = true;
        next();
      });
      req.on('error', () => fail('invalid_json'));
    }
  );
}

import type { IncomingMessage } from 'node:http';
import { CanonicalApiException } from '../auth/auth.service';
import { hasDuplicateKey } from '../carrier-address-mapping/mapping-snapshot';
import { isJsonMediaType } from '../shipment-drafts/shipment-draft-body-parser';

export const RETURN_SCAN_PATH = '/api/v1/returns/scans';
/** A scan body is one waybill; 4 KiB is many times that. */
export const RETURN_SCAN_BODY_LIMIT = 4 * 1024;
const UTF8 = new TextDecoder('utf-8', { fatal: true });

type ScanRequest = IncomingMessage & { body?: unknown };
export type Problem = 'too_large' | 'invalid_json' | 'duplicate_key' | 'not_json';

const ERRORS: Record<Problem, { status: number; code: string; message: string }> = {
  too_large: { status: 413, code: 'PAYLOAD_TOO_LARGE', message: 'Nội dung yêu cầu quá lớn' },
  invalid_json: { status: 400, code: 'VALIDATION_ERROR', message: 'Nội dung JSON không hợp lệ' },
  duplicate_key: { status: 400, code: 'VALIDATION_ERROR', message: 'Một trường bị gửi hai lần' },
  not_json: {
    status: 415,
    code: 'UNSUPPORTED_MEDIA_TYPE',
    message: 'Nội dung phải là JSON UTF-8 không nén',
  },
};

/** The transport problem of each request, kept off the request object itself (D4, D6). */
const problems = new WeakMap<IncomingMessage, Problem>();

/**
 * D4 + D6: raises the problem the reader recorded for this request, in the canonical envelope. Called
 * by the handler, after SessionGuard and PermissionsGuard, so an anonymous or unpermitted caller gets
 * 401/403 whatever the body. The submitted text is never echoed.
 */
export function throwScanBodyProblem(req: IncomingMessage): void {
  const problem = problems.get(req);
  if (!problem) return;
  const { status, code, message } = ERRORS[problem];
  throw new CanonicalApiException(status, code, message, false, undefined, [
    { field: 'body', code: problem.toUpperCase(), message },
  ]);
}

/**
 * The declared length as a decimal (`00` is empty). `null` when absent, `NaN` when it is not a
 * plain decimal, so `0x10`, `1e3` or `+5` never pass as a size.
 */
export function declaredLength(value: string | undefined): number | null {
  if (value === undefined) return null;
  return /^\d{1,15}$/.test(value) ? Number.parseInt(value, 10) : Number.NaN;
}

/** JSON.parse, refusing any object that repeats a key (the hidden first value is never validated). */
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
  return hasDuplicateKey(text) ? { ok: false, problem: 'duplicate_key' } : { ok: true, value };
}

/**
 * Route-scoped reader for /returns/scans (D6). Registered before the global JSON parser, it consumes
 * every body sent on the path, so that parser never sees one. It never answers: an oversized,
 * malformed, duplicate-key, non-JSON or compressed body is recorded and the request continues, so
 * the guards answer first (D4) and the handler raises the problem. At most 4 KiB is buffered; the
 * rest of an oversized or refused body is drained unread before the request continues. Only POST
 * keeps its body. A request without a body continues untouched.
 */
export function registerReturnScanBodyParser(app: { use: (...args: any[]) => unknown }): void {
  app.use(
    RETURN_SCAN_PATH,
    function returnScanBodyParser(req: ScanRequest, _res: unknown, next: () => void) {
      const length = declaredLength(req.headers['content-length']);
      const chunked = req.headers['transfer-encoding'] !== undefined;
      if (!chunked && (length === null || length === 0)) return next();
      const post = req.method === 'POST';
      const encoding = String(req.headers['content-encoding'] ?? 'identity').toLowerCase();
      let problem: Problem | undefined;
      if (Number.isNaN(length)) problem = 'invalid_json';
      else if (length !== null && length > RETURN_SCAN_BODY_LIMIT) problem = 'too_large';
      else if (post && (encoding !== 'identity' || !isJsonMediaType(req.headers['content-type'])))
        problem = 'not_json';
      const chunks: Buffer[] = [];
      let size = 0;
      let done = false;
      // The stream is drained before continuing, so the global JSON parser sees a finished request.
      const finish = () => {
        if (done) return;
        done = true;
        if (!problem && post) {
          const parsed = parseScanJson(Buffer.concat(chunks));
          if (parsed.ok) req.body = parsed.value;
          else problem = parsed.problem;
        }
        chunks.length = 0;
        if (problem) problems.set(req, problem);
        next();
      };
      // Bytes are counted even after another problem is recorded: an oversized body is 413 whatever
      // else is wrong with it (D6), chunked or declared.
      req.on('data', (chunk: Buffer) => {
        if (done || problem === 'too_large') return;
        size += chunk.length;
        if (size > RETURN_SCAN_BODY_LIMIT) {
          problem = 'too_large';
          chunks.length = 0;
        } else if (post && !problem) chunks.push(chunk);
      });
      req.on('end', finish);
      req.on('error', () => {
        problem ??= 'invalid_json';
        finish();
      });
    }
  );
}
